use std::{
    collections::BTreeMap,
    convert::Infallible,
    net::{IpAddr, SocketAddr},
    path::{Component, Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::Result;
use axum::{
    Router,
    body::Body,
    extract::{Path as AxumPath, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response, Sse, sse::Event},
    routing::get,
};
use futures_util::StreamExt;
use notify::{
    EventKind, RecursiveMode,
    event::{AccessKind, AccessMode},
};
use notify_debouncer_full::{
    DebounceEventResult, Debouncer, RecommendedCache, new_debouncer, notify::RecommendedWatcher,
};
use rust_embed::RustEmbed;
use serde::Serialize;
use tokio::sync::broadcast;
use tokio_stream::wrappers::BroadcastStream;
use tokio_util::io::ReaderStream;
use tower_http::set_header::SetResponseHeaderLayer;
use walkdir::WalkDir;

#[derive(RustEmbed)]
#[folder = "client/dist/"]
struct Assets;

#[derive(Clone)]
struct AppState {
    dist: Arc<PathBuf>,
    events: broadcast::Sender<ModelEvent>,
}

#[derive(Clone, Debug, Serialize)]
struct ModelEvent {
    kind: &'static str,
    path: String,
}

/// # Errors
///
/// Fails when `dist` cannot be prepared or watched, or the listener fails.
pub async fn run(dist: PathBuf, address: (IpAddr, u16)) -> Result<()> {
    std::fs::create_dir_all(&dist)?;
    let dist = std::fs::canonicalize(dist)?;
    let (events, _) = broadcast::channel(128);
    let _watcher = watch_dist(&dist, events.clone())?;
    let app = app(dist, events);
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(address)).await?;
    eprintln!("viewer listening on http://{}", listener.local_addr()?);
    axum::serve(listener, app).await?;
    Ok(())
}

fn app(dist: PathBuf, events: broadcast::Sender<ModelEvent>) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/api/models", get(models))
        .route("/models/{*path}", get(model))
        .route("/events", get(sse))
        .route("/{*path}", get(frontend_asset))
        .with_state(AppState {
            dist: Arc::new(dist),
            events,
        })
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
}

async fn index() -> Response {
    asset("index.html")
}

async fn frontend_asset(AxumPath(path): AxumPath<String>) -> Response {
    let relative = path.trim_start_matches('/');
    match Assets::get(relative) {
        Some(_) => asset(relative),
        None if is_3mf(Path::new(relative))
            || Path::new(relative)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("stl")) =>
        {
            asset("index.html")
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn asset(path: &str) -> Response {
    match Assets::get(path) {
        Some(file) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            ([(header::CONTENT_TYPE, mime.as_ref())], file.data).into_response()
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn models(State(state): State<AppState>) -> impl IntoResponse {
    axum::Json(list_models(&state.dist))
}

fn list_models(dist: &Path) -> Vec<String> {
    let mut models: Vec<_> = WalkDir::new(dist)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| entry.depth() == 0 || !is_hidden(entry.path(), dist))
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && is_3mf(entry.path()))
        .filter_map(|entry| {
            entry
                .path()
                .strip_prefix(dist)
                .ok()
                .map(|path| path.to_string_lossy().replace('\\', "/"))
        })
        .collect();
    models.sort();
    models
}

fn is_hidden(path: &Path, root: &Path) -> bool {
    path.strip_prefix(root).ok().is_some_and(|relative| {
        relative
            .components()
            .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
    })
}

fn is_3mf(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("3mf"))
}

async fn model(State(state): State<AppState>, AxumPath(path): AxumPath<String>) -> Response {
    let relative = Path::new(path.trim_start_matches('/'));
    if path.starts_with('/')
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        || is_hidden(relative, Path::new(""))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let requested = state.dist.join(relative);
    let Ok(canonical_root) = tokio::fs::canonicalize(&*state.dist).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let canonical = match tokio::fs::canonicalize(&requested).await {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return StatusCode::NOT_FOUND.into_response();
        }
        Err(_) => return StatusCode::FORBIDDEN.into_response(),
    };
    if !canonical.starts_with(&canonical_root)
        || is_hidden(&canonical, &canonical_root)
        || !is_3mf(&canonical)
        || !canonical.is_file()
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    match tokio::fs::File::open(canonical).await {
        Ok(file) => (
            [(header::CONTENT_TYPE, "model/3mf")],
            Body::from_stream(ReaderStream::new(file)),
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn sse(
    State(state): State<AppState>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let stream = BroadcastStream::new(state.events.subscribe()).filter_map(|message| async move {
        match message {
            Ok(event) => Some(Ok(Event::default()
                .json_data(event)
                .expect("ModelEvent has only string fields, so it always serializes"))),
            Err(_) => None,
        }
    });
    Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::new().interval(Duration::from_secs(15)))
}

fn watch_dist(
    dist: &Path,
    sender: broadcast::Sender<ModelEvent>,
) -> notify::Result<Debouncer<RecommendedWatcher, RecommendedCache>> {
    let root = dist.to_path_buf();
    let mut watcher = new_debouncer(
        Duration::from_millis(300),
        None,
        move |result: DebounceEventResult| {
            let Ok(events) = result else { return };
            let mut changes: BTreeMap<String, &'static str> = BTreeMap::new();
            for event in events {
                let Some(kind) = classify_event(event.kind) else {
                    continue;
                };
                for path in &event.paths {
                    if !is_3mf(path) || is_hidden(path, &root) {
                        continue;
                    }
                    if let Ok(relative) = path.strip_prefix(&root) {
                        let path = relative.to_string_lossy().replace('\\', "/");
                        changes
                            .entry(path)
                            .and_modify(|current| {
                                if event_priority(kind) > event_priority(current) {
                                    *current = kind;
                                }
                            })
                            .or_insert(kind);
                    }
                }
            }
            for (path, kind) in changes {
                let _ = sender.send(ModelEvent { kind, path });
            }
        },
    )?;
    watcher.watch(dist, RecursiveMode::Recursive)?;
    Ok(watcher)
}

fn classify_event(kind: EventKind) -> Option<&'static str> {
    match kind {
        EventKind::Create(_) => Some("add"),
        EventKind::Modify(_) | EventKind::Access(AccessKind::Close(AccessMode::Write)) => {
            Some("change")
        }
        EventKind::Remove(_) => Some("unlink"),
        _ => None,
    }
}

fn event_priority(kind: &str) -> u8 {
    match kind {
        "unlink" => 3,
        "add" => 2,
        _ => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::to_bytes, http::Request};
    use tower::ServiceExt;

    fn has_extension(path: &str, extension: &str) -> bool {
        Path::new(path)
            .extension()
            .is_some_and(|actual| actual.eq_ignore_ascii_case(extension))
    }

    fn fixture() -> (tempfile::TempDir, Router) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("nested")).unwrap();
        std::fs::write(dir.path().join("z.3mf"), "solid z").unwrap();
        std::fs::write(dir.path().join("nested/a.3mf"), "solid a").unwrap();
        std::fs::write(dir.path().join("no.txt"), "no").unwrap();
        std::fs::create_dir(dir.path().join(".scad-live-tmp")).unwrap();
        std::fs::write(dir.path().join(".scad-live-tmp/x.3mf"), "hidden").unwrap();
        let (tx, _) = broadcast::channel(8);
        let router = app(dir.path().to_path_buf(), tx);
        (dir, router)
    }

    async fn request(app: Router, uri: &str) -> Response {
        app.oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn api_is_sorted_and_hides_temporary_files() {
        let (_dir, app) = fixture();
        let response = request(app, "/api/models").await;
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(body, r#"["nested/a.3mf","z.3mf"]"#);
    }

    #[tokio::test]
    async fn model_security_and_content_type() {
        let (dir, app) = fixture();
        let response = request(app.clone(), "/models/nested/a.3mf").await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "model/3mf");
        assert_eq!(
            to_bytes(response.into_body(), usize::MAX).await.unwrap(),
            "solid a"
        );
        assert_eq!(
            request(app.clone(), "/models/no.txt").await.status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            request(app.clone(), "/models/%2e%2e/no.txt").await.status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            request(app.clone(), "/models/missing.3mf").await.status(),
            StatusCode::NOT_FOUND
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/passwd", dir.path().join("escape.3mf")).unwrap();
            assert_eq!(
                request(app.clone(), "/models/escape.3mf").await.status(),
                StatusCode::FORBIDDEN
            );
        }
    }

    #[tokio::test]
    async fn rejects_directories_hidden_targets_and_legacy_downloads() {
        let (dir, app) = fixture();
        std::fs::create_dir(dir.path().join("directory.3mf")).unwrap();
        std::fs::write(dir.path().join("legacy.stl"), "legacy").unwrap();
        for path in ["directory.3mf", ".scad-live-tmp/x.3mf", "legacy.stl"] {
            assert_eq!(
                request(app.clone(), &format!("/models/{path}"))
                    .await
                    .status(),
                StatusCode::FORBIDDEN
            );
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                dir.path().join(".scad-live-tmp/x.3mf"),
                dir.path().join("hidden.3mf"),
            )
            .unwrap();
            assert_eq!(
                request(app, "/models/hidden.3mf").await.status(),
                StatusCode::FORBIDDEN
            );
        }
    }

    #[tokio::test]
    async fn methods_assets_and_cache_policy() {
        let (_dir, app) = fixture();
        let post = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/models")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post.status(), StatusCode::METHOD_NOT_ALLOWED);
        let embedded: Vec<_> = Assets::iter().map(std::borrow::Cow::into_owned).collect();
        assert!(embedded.iter().any(|path| path == "index.html"));
        assert!(
            embedded
                .iter()
                .any(|path| path.starts_with("static/") && has_extension(path, "js"))
        );
        assert!(
            embedded
                .iter()
                .any(|path| path.starts_with("static/") && has_extension(path, "css"))
        );
        for uri in std::iter::once("/".to_string()).chain(
            embedded
                .iter()
                .filter(|path| *path != "index.html")
                .map(|path| format!("/{path}")),
        ) {
            let response = request(app.clone(), &uri).await;
            assert_eq!(response.status(), StatusCode::OK, "{uri}");
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            let expected = if has_extension(&uri, "js") {
                "text/javascript"
            } else if has_extension(&uri, "css") {
                "text/css"
            } else if has_extension(&uri, "svg") {
                "image/svg+xml"
            } else {
                "text/html"
            };
            assert_eq!(response.headers()[header::CONTENT_TYPE], expected, "{uri}");
        }

        let index = request(app.clone(), "/").await;
        let html = String::from_utf8(
            to_bytes(index.into_body(), usize::MAX)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap();
        let references: Vec<_> = html
            .split(['"', '\''])
            .filter(|part| part.starts_with('/') && *part != "/")
            .collect();
        assert!(!references.is_empty());
        for reference in references {
            assert_eq!(
                request(app.clone(), reference).await.status(),
                StatusCode::OK,
                "index reference {reference}"
            );
        }
        assert_eq!(
            request(app.clone(), "/static/does-not-exist.js")
                .await
                .status(),
            StatusCode::NOT_FOUND
        );

        let spa = request(app, "/nested/a.3mf").await;
        assert_eq!(spa.status(), StatusCode::OK);
        assert_eq!(spa.headers()[header::CONTENT_TYPE], "text/html");
        let spa_html = String::from_utf8(
            to_bytes(spa.into_body(), usize::MAX)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap();
        assert_eq!(spa_html, html);
    }

    #[test]
    fn classifies_only_visible_3mf_events() {
        let root = Path::new("dist");
        assert!(is_3mf(Path::new("dist/a.3MF")));
        assert!(!is_3mf(Path::new("dist/a.txt")));
        assert!(is_hidden(Path::new("dist/.scad-live-tmp/a.3mf"), root));
        assert!(!is_hidden(Path::new("dist/nested/a.3mf"), root));
        assert_eq!(
            classify_event(EventKind::Access(AccessKind::Close(AccessMode::Write))),
            Some("change")
        );
    }
}
