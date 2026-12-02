//! The viewer of the real binary in a real browser, for what only a browser's engine shows:
//! sizes and where things lie, the colours the theme resolves to, the WebGL scene the theme
//! reloads, the Tab order, the requests of the page, and the real watcher rendering SCAD with
//! `OpenSCAD`. The rest of the page is tested in jsdom (`client/src/App.test.js`).
//!
//! One browser and one server at a time: the tests run one after another, in the order they
//! are written, against a base camp in a temporary directory whose dist holds the box of
//! tests/fixtures/dist. The server needs `openscad` on its PATH, as the binary does.
//! `cargo test --test page -- <words>` runs the tests whose titles hold any of the words;
//! SHOTS=<directory> saves the pictures the tests take for a person to look at.
#![allow(clippy::unwrap_used)] // helpers outside #[test] fns
use serde_json::{Value, json};
use std::{
    future::Future,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    pin::Pin,
    process::{Child, Command, Stdio},
    sync::Arc,
    time::{Duration, Instant},
};

use browser::{Page, TRIES, free_port};

#[path = "support/browser.rs"]
mod browser;

type Run = Pin<Box<dyn Future<Output = ()> + Send>>;
/// What a test does on the page and the server.
type Body = Box<dyn Fn(Arc<Page>, Arc<Camp>) -> Run>;
/// A test: its title, and what it does.
type Test = (String, Body);

/// What every document of the page runs first: it keeps the errors the page reports.
const PAGE_JS: &str = "window.__errors = []; \
    const error = console.error.bind(console); \
    console.error = (...args) => { window.__errors.push(args.map(String).join(' ')); error(...args); }; \
    addEventListener('error', (event) => window.__errors.push(String(event.message))); \
    addEventListener('unhandledrejection', (event) => window.__errors.push(String(event.reason)));";

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
/// How long `OpenSCAD` may take to render the fixture.
const RENDERING: Duration = Duration::from_secs(30);

/// The server of the real binary, on a port the system chose, over a base camp in a
/// temporary directory.
struct Camp {
    process: Child,
    base: String,
    dir: tempfile::TempDir,
    http: reqwest::Client,
}

impl Camp {
    async fn start() -> Self {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("dist")).unwrap();
        std::fs::create_dir_all(dir.path().join("assets")).unwrap();
        let http = reqwest::Client::new();
        for _ in 0..TRIES {
            Self::lay_out(dir.path());
            let port = free_port();
            let mut process = Command::new(env!("CARGO_BIN_EXE_scad-live"))
                .arg(dir.path())
                .env("PORT", port.to_string())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let base = format!("http://127.0.0.1:{port}");
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                if let Ok(answer) = http.get(format!("{base}/api/models")).send().await
                    && answer.status().is_success()
                {
                    return Self {
                        process,
                        base,
                        dir,
                        http,
                    };
                }
                // a port that was free may be taken by the time the server binds it
                if process.try_wait().unwrap().is_some() {
                    break;
                }
                assert!(Instant::now() < deadline, "the server did not answer");
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        panic!("the server did not start");
    }

    /// Lays the base camp out as every test begins with it: the box alone in dist, and no
    /// SCAD source.
    fn lay_out(base: &Path) {
        for directory in ["dist", "assets"] {
            for entry in std::fs::read_dir(base.join(directory)).unwrap() {
                let entry = entry.unwrap();
                if directory == "dist" && entry.file_name() == "box.3mf" {
                    continue;
                }
                if entry.file_type().unwrap().is_dir() {
                    std::fs::remove_dir_all(entry.path()).unwrap();
                } else {
                    std::fs::remove_file(entry.path()).unwrap();
                }
            }
        }
        let box_3mf = std::fs::read(format!("{FIXTURES}/dist/box.3mf")).unwrap();
        let path = base.join("dist/box.3mf");
        if std::fs::read(&path).ok().as_ref() != Some(&box_3mf) {
            std::fs::write(path, box_3mf).unwrap();
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.dir.path().join(relative)
    }

    async fn get(&self, path: &str) -> reqwest::Response {
        self.http.get(self.url(path)).send().await.unwrap()
    }

    async fn models(&self) -> Vec<String> {
        self.get("/api/models").await.json().await.unwrap()
    }
}

impl Drop for Camp {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

// ---- what the tests look at ----

async fn shows(page: &Page, selector: &str, expected: &str) {
    shows_within(page, selector, expected, Duration::from_secs(5)).await;
}

async fn shows_within(page: &Page, selector: &str, expected: &str, patience: Duration) {
    let deadline = Instant::now() + patience;
    loop {
        let shown = page
            .js(
                "return document.querySelector(arguments[0])?.textContent ?? null;",
                json!([selector]),
            )
            .await;
        if shown == json!(expected) {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "{selector} does not show {expected} after {patience:?}: it shows {shown}"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn state(page: &Page, expected: &str) {
    shows(page, "#state", expected).await;
}

async fn viewer(page: &Page) -> Value {
    page.js("return window.__scadLive.getViewerState();", Value::Null)
        .await
}

async fn yes(page: &Page, script: &str) -> bool {
    page.js(script, Value::Null).await == json!(true)
}

async fn open_picker(page: &Page) {
    page.click("#models").await;
    page.until(
        "the picker is open with its filter focused",
        "return document.getElementById('model-picker').open \
             && document.activeElement === document.getElementById('model-search');",
        Value::Null,
    )
    .await;
}

async fn pick_model(page: &Page, path: &str) {
    open_picker(page).await;
    page.click("#model-dirs [data-dir=\"\"]").await;
    page.type_in("#model-search", path).await;
    page.click(&format!("#model-results [data-path=\"{path}\"]"))
        .await;
    page.until(
        "the picker is closed",
        "return !document.getElementById('model-picker').open;",
        Value::Null,
    )
    .await;
}

fn close_to(after: &Value, before: &Value) {
    let [after, before] = [after, before].map(|value| value.as_array().unwrap().clone());
    for (after, before) in after.iter().zip(&before) {
        let (after, before) = (after.as_f64().unwrap(), before.as_f64().unwrap());
        assert!((after - before).abs() < 5e-9, "{after} != {before}");
    }
}

/// What the theme's tokens resolve to on the page.
async fn tokens(page: &Page) -> Value {
    page.js(
        "return Object.fromEntries(['--surface', '--surface-raised', '--on-surface', '--muted', \
             '--border', '--accent', '--model', '--grid-major', '--grid-minor', '--danger'] \
             .map((name) => [name, getComputedStyle(document.documentElement) \
                 .getPropertyValue(name).trim()]));",
        Value::Null,
    )
    .await
}

/// The roles fixture, made so that only the referenced material names tell the roles apart:
/// equal display colours, the palette in reversed order with the references adjusted, and new
/// resource IDs.
fn disguised_roles() -> Vec<u8> {
    let fixture = std::fs::read(format!("{FIXTURES}/material-roles.3mf")).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(fixture)).unwrap();
    let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).unwrap();
        let name = file.name().to_owned();
        let mut content = Vec::new();
        file.read_to_end(&mut content).unwrap();
        if name == "3D/3dmodel.model" {
            let xml = String::from_utf8(content)
                .unwrap()
                .replace("#75C8E8FF", "#DBE955FF");
            let primary = r##"<base name="primary" displaycolor="#DBE955FF"/>"##;
            let secondary = r##"<base name="secondary" displaycolor="#DBE955FF"/>"##;
            let pair = format!("{primary}{secondary}");
            assert!(xml.contains(&pair), "the fixture's palette changed");
            content = xml
                .replace(&pair, &format!("{secondary}{primary}"))
                .replace("pindex=\"0\"", "pindex=\"swap\"")
                .replace("pindex=\"1\"", "pindex=\"0\"")
                .replace("pindex=\"swap\"", "pindex=\"1\"")
                .replace("id=\"1\"", "id=\"81\"")
                .replace("id=\"2\"", "id=\"82\"")
                .replace("id=\"3\"", "id=\"83\"")
                .replace("id=\"4\"", "id=\"84\"")
                .into_bytes();
        }
        out.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        out.write_all(&content).unwrap();
    }
    out.finish().unwrap().into_inner()
}

// ---- the tests ----

async fn loads_without_errors(page: Arc<Page>, camp: Arc<Camp>) {
    page.open(&camp.url("/")).await;
    state(&page, "Ready").await;
    shows(&page, "#dimensions", "10.0 × 20.0 × 30.0 mm").await;
    page.until(
        "box.3mf is selected at /box.3mf",
        "return document.getElementById('models').dataset.value === 'box.3mf' \
             && location.pathname === '/box.3mf' && location.search === '';",
        Value::Null,
    )
    .await;
    let fonts = page
        .js(
            "return ['h1', 'label[for=\"models\"]'].map((selector) => { \
                 const style = getComputedStyle(document.querySelector(selector)); \
                 return [style.fontSize, style.fontWeight, style.lineHeight]; });",
            Value::Null,
        )
        .await;
    assert_eq!(
        fonts,
        json!([["17px", "600", "22.1px"], ["12px", "400", "16.8px"]]),
        "the heading and the caption are not of the type scale"
    );
    assert!(
        yes(
            &page,
            "return document.getElementById('models').getBoundingClientRect().height >= 44;"
        )
        .await,
        "the model selector is lower than 44px"
    );
    shows(&page, "#grid-pitch-value", "1 mm").await;
    assert_eq!(
        page.js("return window.__errors;", Value::Null).await,
        json!([]),
        "the page reported errors"
    );
}

async fn theme_tokens(page: &Page, camp: &Camp, theme: &str, expected: Value, surface: &str) {
    page.look(theme, 1280, 720).await;
    page.open(&camp.url("/")).await;
    assert_eq!(tokens(page).await, expected, "the {theme} tokens");
    assert_eq!(
        viewer(page).await["sceneBackground"],
        json!(surface),
        "the {theme} scene background"
    );
}

async fn sumi_tokens(page: Arc<Page>, camp: Arc<Camp>) {
    let expected = json!({
        "--surface": "#191919",
        "--surface-raised": "#232323",
        "--on-surface": "#e6e6e6",
        "--muted": "#9a9a9a",
        "--border": "#333333",
        "--accent": "#d7ef52",
        "--model": "#dbe955",
        "--grid-major": "#626b52",
        "--grid-minor": "#292d25",
        "--danger": "#ff6b6b",
    });
    theme_tokens(&page, &camp, "dark", expected, "#191919").await;
}

async fn kinari_tokens(page: Arc<Page>, camp: Arc<Camp>) {
    let expected = json!({
        "--surface": "#faf6ef",
        "--surface-raised": "#fffdf8",
        "--on-surface": "#3a2f28",
        "--muted": "#6f6257",
        "--border": "#e3d9c9",
        "--accent": "#526400",
        "--model": "#899936",
        "--grid-major": "#9f9789",
        "--grid-minor": "#d4ccbf",
        "--danger": "#9c2b1d",
    });
    theme_tokens(&page, &camp, "light", expected, "#faf6ef").await;
}

async fn reloads_for_color_scheme(page: Arc<Page>, camp: Arc<Camp>) {
    page.look("dark", 1280, 720).await;
    page.open(&camp.url("/")).await;
    state(&page, "Ready").await;
    assert_eq!(
        viewer(&page).await["sceneBackground"],
        json!("#191919"),
        "the dark scene background"
    );
    page.js("window.__before = true;", Value::Null).await;
    page.look("light", 1280, 720).await;
    page.until(
        "the page loaded again",
        "return !window.__before && document.getElementById('state')?.textContent === 'Ready';",
        Value::Null,
    )
    .await;
    assert_eq!(
        viewer(&page).await["sceneBackground"],
        json!("#faf6ef"),
        "the scene background after the page loaded in the light"
    );
}

async fn picker_tab_order(page: Arc<Page>, camp: Arc<Camp>) {
    std::fs::create_dir_all(camp.path("dist/nested/sub")).unwrap();
    std::fs::copy(
        camp.path("dist/box.3mf"),
        camp.path("dist/nested/sub/second.3mf"),
    )
    .unwrap();
    page.open(&camp.url("/nested/sub/second.3mf")).await;
    page.until(
        "two models are listed",
        "return document.getElementById('models').dataset.count === '2';",
        Value::Null,
    )
    .await;
    open_picker(&page).await;
    assert!(
        yes(
            &page,
            "const options = [...document.querySelectorAll('#model-picker [role=\"option\"]')]; \
             return options.length > 0 && options.every((option) => option.tabIndex < 0);"
        )
        .await,
        "a picker option is in the tab order"
    );

    // Tab toggles between dirs and files while keeping focus on the single search input.
    assert!(
        yes(
            &page,
            "return document.querySelector('.pane.dirs.pane-active') !== null \
                 && document.querySelector('#model-dirs [data-kind=\"parent\"].active') !== null;"
        )
        .await,
        "picker did not start with dirs pane and ../ active"
    );
    page.keys(&["\u{E004}"]).await;
    page.until(
        "Tab switches active pane to files without moving DOM focus",
        "return document.activeElement === document.getElementById('model-search') \
             && document.querySelector('.pane.files.pane-active') !== null;",
        Value::Null,
    )
    .await;

    // Ctrl+H returns to dirs; Ctrl+J moves down; Enter selects scope, clears query, and keeps focus.
    page.keys(&["\u{E009}", "h"]).await;
    page.until(
        "Ctrl+H switches back to dirs pane",
        "return document.querySelector('.pane.dirs.pane-active') !== null;",
        Value::Null,
    )
    .await;
    page.type_in("#model-search", "nested").await;
    page.keys(&["\u{E009}", "j"]).await;
    page.keys(&["\u{E009}", "k"]).await;
    page.click("#model-dirs [data-dir=\"nested\"]").await;
    page.until(
        "clicking a directory clears the query, keeps focus on search, and activates files",
        "return document.activeElement === document.getElementById('model-search') \
             && document.getElementById('model-search').value === '' \
             && document.querySelector('.pane.files.pane-active') !== null;",
        Value::Null,
    )
    .await;

    // Escape closes the dialog and returns focus to the model opener.
    page.keys(&["\u{E00C}"]).await;
    page.until(
        "Escape closes the picker and returns focus to the opener",
        "return !document.getElementById('model-picker').open \
             && document.activeElement === document.getElementById('models');",
        Value::Null,
    )
    .await;
}

/// The picker's width and height to the window's, and its columns' widths to their row's: the left,
/// the right, whether they share a row, whether the left fills it and the right lies below it.
const PICKER_GEOMETRY: &str = "const dialog = document.getElementById('model-picker'); \
    const rect = dialog.getBoundingClientRect(); \
    const row = dialog.querySelector('.columns').getBoundingClientRect(); \
    const left = dialog.querySelector('.dirs').getBoundingClientRect(); \
    const right = dialog.querySelector('.files').getBoundingClientRect(); \
    return { ratio: rect.width / innerWidth, heightRatio: rect.height / innerHeight, \
        left: left.width / row.width, right: right.width / row.width, \
        sameRow: Math.abs(left.top - right.top) < 2, \
        leftFull: Math.abs(left.width - row.width) < 2, \
        stacked: left.bottom <= right.top + 1 };";

async fn picker_width(page: Arc<Page>, camp: Arc<Camp>) {
    page.look("light", 1280, 800).await;
    page.open(&camp.url("/")).await;
    state(&page, "Ready").await;
    open_picker(&page).await;
    let geometry = page.js(PICKER_GEOMETRY, Value::Null).await;
    let number = |key: &str| geometry[key].as_f64().unwrap();
    assert!((number("ratio") - 0.8).abs() < 0.005, "{geometry}");
    assert!((number("heightRatio") - 0.85).abs() < 0.02, "{geometry}");
    assert!((number("left") - 0.3).abs() < 0.05, "{geometry}");
    assert!((number("right") - 0.7).abs() < 0.05, "{geometry}");
    assert_eq!(geometry["sameRow"], json!(true), "{geometry}");
    page.shot("picker-light-1280").await;
}

async fn picker_independent_scroll(page: Arc<Page>, camp: Arc<Camp>) {
    let fixture = camp.path("dist/box.3mf");
    for group in 0..32 {
        let dir = camp.path(&format!("dist/group-{group:02}/sub"));
        std::fs::create_dir_all(&dir).unwrap();
        for item in 0..2 {
            std::fs::copy(&fixture, dir.join(format!("part-{group:02}-{item}.3mf"))).unwrap();
        }
    }
    page.look("dark", 1280, 800).await;
    page.open(&camp.url("/group-00/sub/part-00-0.3mf")).await;
    state(&page, "Ready").await;
    open_picker(&page).await;
    // Switch to dist so both panes overflow independently.
    page.click("#model-dirs [data-dir=\"\"]").await;
    page.until(
        "dist scope loads all models",
        "return document.querySelectorAll('#model-results [data-kind=\"file\"]').length >= 65;",
        Value::Null,
    )
    .await;
    page.shot("picker-dark-1280").await;

    let before = page
        .js(
            "const dialog = document.getElementById('model-picker'); \
             const dirs = document.getElementById('model-dirs'); \
             const results = document.getElementById('model-results'); \
             const firstFile = results.querySelector('[data-kind=\"file\"]').getBoundingClientRect().top; \
             return { dialogOverflows: dialog.scrollHeight > dialog.clientHeight + 1, \
                 dirsOverflows: dirs.scrollHeight > dirs.clientHeight, \
                 resultsOverflows: results.scrollHeight > results.clientHeight, \
                 firstFile, resultsTop: results.scrollTop };",
            Value::Null,
        )
        .await;
    assert_eq!(before["dialogOverflows"], json!(false), "{before}");
    assert_eq!(before["dirsOverflows"], json!(true), "{before}");
    assert_eq!(before["resultsOverflows"], json!(true), "{before}");

    // Scroll left pane to the very bottom: right pane must stay pinned at top.
    let after_scroll = page
        .js(
            "const dirs = document.getElementById('model-dirs'); \
             const results = document.getElementById('model-results'); \
             dirs.scrollTop = dirs.scrollHeight; \
             const firstFile = results.querySelector('[data-kind=\"file\"]').getBoundingClientRect().top; \
             return { dirsScrollTop: dirs.scrollTop, resultsScrollTop: results.scrollTop, firstFile };",
            Value::Null,
        )
        .await;
    assert!(
        after_scroll["dirsScrollTop"].as_f64().unwrap() > 100.0,
        "{after_scroll}"
    );
    assert_eq!(after_scroll["resultsScrollTop"], json!(0), "{after_scroll}");
    assert!(
        (after_scroll["firstFile"].as_f64().unwrap() - before["firstFile"].as_f64().unwrap()).abs()
            < 1.0,
        "right pane moved when left pane scrolled: before={before} after={after_scroll}"
    );

    // Clicking the bottom-most directory shows its files immediately at the top of the right pane,
    // keeps focus in the search input, and pins sticky ../ even when the left pane is scrolled.
    page.click("#model-dirs [data-dir=\"group-31/sub\"]").await;
    page.until(
        "bottom directory files appear immediately at top of right pane with search focused",
        "const results = document.getElementById('model-results'); \
         const first = results.querySelector('[data-kind=\"file\"]'); \
         const rRect = results.getBoundingClientRect(); \
         const fRect = first?.getBoundingClientRect(); \
         return document.activeElement === document.getElementById('model-search') \
             && results.scrollTop === 0 \
             && first?.dataset.path === 'group-31/sub/part-31-0.3mf' \
             && fRect.top >= rRect.top - 1 && fRect.bottom <= rRect.bottom + 1;",
        Value::Null,
    )
    .await;

    let sticky = page
        .js(
            "const dirs = document.getElementById('model-dirs'); \
             dirs.scrollTop = dirs.scrollHeight; \
             const dRect = dirs.getBoundingClientRect(); \
             const pRect = dirs.querySelector('[data-kind=\"parent\"]').getBoundingClientRect(); \
             return { topDiff: Math.abs(pRect.top - dRect.top), visible: pRect.bottom > dRect.top };",
            Value::Null,
        )
        .await;
    assert!(
        sticky["topDiff"].as_f64().unwrap() <= 2.0 && sticky["visible"] == json!(true),
        "../ row did not stay sticky at top of scrolled left pane: {sticky}"
    );
    page.shot("picker-dark-nested-1280").await;
}

async fn picker_stacks(page: Arc<Page>, camp: Arc<Camp>) {
    page.look("light", 560, 720).await;
    page.open(&camp.url("/")).await;
    state(&page, "Ready").await;
    open_picker(&page).await;
    let geometry = page.js(PICKER_GEOMETRY, Value::Null).await;
    assert!(
        (geometry["ratio"].as_f64().unwrap() - 0.8).abs() < 0.005,
        "{geometry}"
    );
    assert_eq!(geometry["leftFull"], json!(true), "{geometry}");
    assert_eq!(geometry["stacked"], json!(true), "{geometry}");
    page.shot("picker-light-560").await;
}

async fn same_origin(page: Arc<Page>, camp: Arc<Camp>) {
    page.open(&camp.url("/")).await;
    state(&page, "Ready").await;
    let requests = page
        .js(
            "return performance.getEntriesByType('navigation') \
                 .concat(performance.getEntriesByType('resource')).map((entry) => entry.name);",
            Value::Null,
        )
        .await;
    let requests = requests.as_array().unwrap();
    assert!(!requests.is_empty(), "the page requested nothing");
    for url in requests {
        assert!(
            url.as_str()
                .unwrap()
                .starts_with(&format!("{}/", camp.base)),
            "{url} is not of the application"
        );
    }
}

async fn layout_bounded(page: &Page, camp: &Camp, width: u32) {
    page.look("light", width, 720).await;
    page.open(&camp.url("/")).await;
    state(page, "Ready").await;
    assert!(
        yes(
            page,
            "return document.getElementById('models').getBoundingClientRect().height >= 44;"
        )
        .await,
        "the model selector is lower than 44px"
    );
    let hint = yes(
        page,
        "return document.querySelector('.hint').checkVisibility();",
    )
    .await;
    assert_eq!(hint, width > 560, "the hint at {width}px");
    assert!(
        yes(
            page,
            "return document.documentElement.scrollWidth === innerWidth \
                 && document.documentElement.scrollHeight === innerHeight;"
        )
        .await,
        "the page scrolls at {width}px"
    );
}

async fn roles_and_geometry(page: &Page, camp: &Camp, theme: &str, width: u32) {
    std::fs::write(camp.path("dist/roles.3mf"), disguised_roles()).unwrap();
    page.look(theme, width, 800).await;
    page.open(&camp.url("/roles.3mf")).await;
    state(page, "Ready").await;
    shows(page, "#dimensions", "20.0 × 10.0 × 2.0 mm").await;
    shows(page, "[aria-label=\"Material roles\"]", "primarysecondary").await;
    assert_eq!(
        viewer(page).await["materialRoles"],
        json!(["primary", "secondary"]),
        "the roles the scene holds"
    );
    assert!(
        yes(
            page,
            "return document.documentElement.scrollWidth === innerWidth;"
        )
        .await,
        "the page scrolls sideways at {width}px"
    );
    page.shot(&format!("roles-{theme}-{width}")).await;
    pick_model(page, "box.3mf").await;
    shows(page, "[aria-label=\"Material roles\"]", "primary").await;
}

async fn scad_rebuilds(page: Arc<Page>, camp: Arc<Camp>) {
    let source = camp.path("assets/watch-roles.scad");
    let output = camp.path("dist/watch-roles.3mf");
    let valid = include_str!("fixtures/material-roles.scad");
    std::fs::write(&source, valid).unwrap();
    let deadline = Instant::now() + RENDERING;
    while !camp
        .models()
        .await
        .iter()
        .any(|model| model == "watch-roles.3mf")
    {
        assert!(
            Instant::now() < deadline,
            "watch-roles.3mf was not published"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    page.open(&camp.url("/watch-roles.3mf")).await;
    shows_within(&page, "#dimensions", "20.0 × 10.0 × 2.0 mm", RENDERING).await;
    let before = std::fs::read(&output).unwrap();
    let response = camp.get("/models/watch-roles.3mf").await;
    assert_eq!(
        response.headers()["content-type"],
        "model/3mf",
        "the type of the model"
    );
    assert_eq!(
        response.bytes().await.unwrap().as_ref(),
        before.as_slice(),
        "the server gives another file than the dist holds"
    );
    let camera = viewer(&page).await["camera"].clone();

    std::fs::write(&source, valid.replace("\"secondary\"]", "\"primary\"]")).unwrap();
    tokio::time::sleep(Duration::from_millis(1600)).await;
    assert_eq!(
        std::fs::read(&output).unwrap(),
        before,
        "the failed render replaced the last good file"
    );
    // the page still shows the last good model: the watcher's own news of the first render
    // may land after the page opened on it, which reads it again (Updated)
    let shown = page
        .js(
            "return [document.getElementById('state').textContent, \
                 document.getElementById('dimensions').textContent];",
            Value::Null,
        )
        .await;
    assert!(
        shown == json!(["Ready", "20.0 × 10.0 × 2.0 mm"])
            || shown == json!(["Updated", "20.0 × 10.0 × 2.0 mm"]),
        "the failed render reached the page: {shown}"
    );
    assert!(
        !camp
            .models()
            .await
            .iter()
            .any(|name| name.contains(".scad-live-tmp")
                || Path::new(name)
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("stl"))),
        "a temporary or legacy file is listed"
    );

    std::fs::write(&source, valid.replace("[10, 10, 2]", "[10, 10, 4]")).unwrap();
    shows_within(&page, "#dimensions", "20.0 × 10.0 × 4.0 mm", RENDERING).await;
    state(&page, "Updated").await;
    close_to(
        &viewer(&page).await["camera"]["position"],
        &camera["position"],
    );

    std::fs::remove_file(&source).unwrap();
    shows_within(&page, "#state", "Missing: watch-roles.3mf", RENDERING).await;
    assert_eq!(
        camp.get("/models/watch-roles.3mf").await.status(),
        reqwest::StatusCode::NOT_FOUND,
        "the model of the removed source is still served"
    );
}

macro_rules! test {
    ($title:expr, $test:ident) => {
        (
            String::from($title),
            Box::new(|page: Arc<Page>, camp: Arc<Camp>| -> Run { Box::pin($test(page, camp)) })
                as Body,
        )
    };
}

/// The tests, in the order they run.
fn tests() -> Vec<Test> {
    let mut tests = vec![
        test!(
            "loads without console errors and reports dimensions",
            loads_without_errors
        ),
        test!("uses canonical Sumi tokens", sumi_tokens),
        test!("uses canonical Kinari tokens", kinari_tokens),
        test!(
            "reloads the WebGL scene when the OS color scheme changes",
            reloads_for_color_scheme
        ),
        test!(
            "picker keeps options out of tab order and honors keyboard navigation and dir click",
            picker_tab_order
        ),
        test!(
            "model picker dialog is about 80 percent wide and 85 percent tall",
            picker_width
        ),
        test!(
            "picker panes scroll independently with sticky parent row",
            picker_independent_scroll
        ),
        test!(
            "stacks picker columns at the 560px breakpoint",
            picker_stacks
        ),
        test!(
            "loads every page resource from the application origin",
            same_origin
        ),
    ];
    for width in [560, 561] {
        tests.push((
            format!("keeps the {width}px layout bounded and applies the hint boundary"),
            Box::new(move |page: Arc<Page>, camp: Arc<Camp>| -> Run {
                Box::pin(async move { layout_bounded(&page, &camp, width).await })
            }) as Body,
        ));
    }
    for theme in ["dark", "light"] {
        for width in [320, 1280] {
            tests.push((
                format!("shows both role names and whole geometry in {theme} at {width}px"),
                Box::new(move |page: Arc<Page>, camp: Arc<Camp>| -> Run {
                    Box::pin(async move { roles_and_geometry(&page, &camp, theme, width).await })
                }) as Body,
            ));
        }
    }
    tests.push(test!(
        "publishes successful SCAD rebuilds, keeps the last file on failure, and removes deleted models",
        scad_rebuilds
    ));
    tests
}

/// What a panic said.
fn said(panic: &(dyn std::any::Any + Send)) -> String {
    panic
        .downcast_ref::<String>()
        .cloned()
        .or_else(|| panic.downcast_ref::<&str>().map(|&said| said.to_owned()))
        .unwrap_or_default()
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&String> = args.iter().filter(|arg| !arg.starts_with('-')).collect();
    let tests: Vec<Test> = tests()
        .into_iter()
        .filter(|(title, _)| words.is_empty() || words.iter().any(|word| title.contains(*word)))
        .collect();
    if args.iter().any(|arg| arg == "--list") {
        for (title, _) in &tests {
            println!("{title}: test");
        }
        return std::process::ExitCode::SUCCESS;
    }
    println!("\nrunning {} tests", tests.len());
    if tests.is_empty() {
        return std::process::ExitCode::SUCCESS;
    }
    let began = Instant::now();
    let camp = Arc::new(Camp::start().await);
    let page = Arc::new(Page::start(&[PAGE_JS]).await);
    let mut failed = Vec::new();
    for (title, test) in &tests {
        // each test begins on a page of no state, in a window of 1280 by 720 in the light,
        // over the base camp as it was laid out
        page.open("about:blank").await;
        page.look("light", 1280, 720).await;
        Camp::lay_out(camp.dir.path());
        let began = Instant::now();
        let ran = tokio::spawn(test(page.clone(), camp.clone())).await;
        let took = began.elapsed().as_secs_f64();
        match ran {
            Ok(()) => println!("test {title} ... ok ({took:.2}s)"),
            Err(error) => {
                println!("test {title} ... FAILED: {}", said(&*error.into_panic()));
                failed.push(title);
            }
        }
    }
    let page = Arc::try_unwrap(page).ok().unwrap();
    page.close().await;
    drop(camp);
    let seconds = began.elapsed().as_secs_f64();
    let count = tests.len();
    if failed.is_empty() {
        println!("\ntest result: ok. {count} passed; 0 failed; finished in {seconds:.2}s\n");
        std::process::ExitCode::SUCCESS
    } else {
        println!("\nfailures:");
        for title in &failed {
            println!("    {title}");
        }
        println!(
            "\ntest result: FAILED. {} passed; {} failed; finished in {seconds:.2}s\n",
            count - failed.len(),
            failed.len()
        );
        std::process::ExitCode::from(101)
    }
}
