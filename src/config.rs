use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::Deserialize;

/// Optional overrides loaded from `--config <file>`. Every key falls back to
/// the base-camp convention (`<base>/dist`, `<base>/assets`, `<base>/modules`).
#[derive(Debug, Default, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub dist: Option<PathBuf>,
    pub assets: Option<PathBuf>,
    pub modules: Option<PathBuf>,
}

/// The three directories scad-live operates on, after resolution.
#[derive(Debug, PartialEq)]
pub struct Paths {
    pub assets: PathBuf,
    pub modules: PathBuf,
    pub dist: PathBuf,
}

impl Config {
    /// # Errors
    ///
    /// Fails when the file cannot be read or is not a valid config.
    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("could not read config file {}", path.display()))?;
        serde_norway::from_str(&text)
            .with_context(|| format!("could not parse config file {}", path.display()))
    }
}

/// Relative override values are anchored to the base camp, not the process
/// cwd; `Path::join` keeps absolute overrides untouched.
#[must_use]
pub fn resolve(base: &Path, config: &Config) -> Paths {
    let anchor = |value: &Option<PathBuf>, name: &str| match value {
        Some(path) => base.join(path),
        None => base.join(name),
    };
    Paths {
        assets: anchor(&config.assets, "assets"),
        modules: anchor(&config.modules, "modules"),
        dist: anchor(&config.dist, "dist"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_base_camp_convention_without_config() {
        let paths = resolve(Path::new("/camp"), &Config::default());
        assert_eq!(paths.assets, PathBuf::from("/camp/assets"));
        assert_eq!(paths.modules, PathBuf::from("/camp/modules"));
        assert_eq!(paths.dist, PathBuf::from("/camp/dist"));
    }

    #[test]
    fn config_overrides_only_the_given_keys() {
        let config = Config {
            dist: Some(PathBuf::from("/elsewhere/out")),
            assets: None,
            modules: None,
        };
        let paths = resolve(Path::new("/camp"), &config);
        assert_eq!(paths.dist, PathBuf::from("/elsewhere/out"));
        assert_eq!(paths.assets, PathBuf::from("/camp/assets"));
        assert_eq!(paths.modules, PathBuf::from("/camp/modules"));
    }

    #[test]
    fn relative_overrides_are_anchored_to_the_base_camp() {
        let config = Config {
            dist: None,
            assets: Some(PathBuf::from("custom/parts")),
            modules: None,
        };
        let paths = resolve(Path::new("/camp"), &config);
        assert_eq!(paths.assets, PathBuf::from("/camp/custom/parts"));
    }

    #[test]
    fn the_shipped_example_config_parses() {
        let config = Config::load(Path::new("docs/examples/config.yaml")).unwrap();
        assert!(config.assets.is_some());
        assert!(config.modules.is_some());
        assert!(config.dist.is_some());
    }

    #[test]
    fn loads_partial_yaml() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("config.yaml");
        std::fs::write(&file, "assets: /cad/parts\n").unwrap();
        let config = Config::load(&file).unwrap();
        assert_eq!(config.assets, Some(PathBuf::from("/cad/parts")));
        assert_eq!(config.dist, None);
        assert_eq!(config.modules, None);
    }

    #[test]
    fn rejects_unknown_keys_and_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("config.yaml");
        std::fs::write(&file, "distt: /typo\n").unwrap();
        assert!(Config::load(&file).is_err());
        assert!(Config::load(&dir.path().join("absent.yaml")).is_err());
    }
}
