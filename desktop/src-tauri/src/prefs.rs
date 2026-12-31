use crate::url_util::is_restorable_page;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
  pub server_url: Option<String>,
  pub allow_insecure_tls: bool,
  pub last_page_url: Option<String>,
}

fn prefs_path() -> Result<PathBuf, String> {
  let dir = dirs::config_dir()
    .ok_or_else(|| "No config directory".to_string())?
    .join("proxora-desktop");
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join("prefs.json"))
}

pub fn load() -> Prefs {
  let Ok(path) = prefs_path() else {
    return Prefs::default();
  };
  let Ok(raw) = fs::read_to_string(path) else {
    return Prefs::default();
  };
  serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save(prefs: &Prefs) -> Result<(), String> {
  let path = prefs_path()?;
  let raw = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
  fs::write(path, raw).map_err(|e| e.to_string())
}

/// Keeps the previous page when `url` is not one to come back to. Returns true when it changed.
pub fn remember_page(prefs: &mut Prefs, url: &str) -> bool {
  let restorable = prefs
    .server_url
    .as_deref()
    .is_some_and(|server| is_restorable_page(url, server));
  if !restorable || prefs.last_page_url.as_deref() == Some(url) {
    return false;
  }
  prefs.last_page_url = Some(url.to_string());
  true
}

pub fn clear_session_fields(prefs: &mut Prefs) {
  prefs.last_page_url = None;
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn login_and_downloads_keep_the_previous_page() {
    let page = "https://proxora.home.arpa/vms";
    let mut prefs = Prefs {
      server_url: Some("https://proxora.home.arpa".into()),
      ..Prefs::default()
    };
    assert!(remember_page(&mut prefs, page));
    assert!(!remember_page(&mut prefs, page));
    for path in ["/login?next=%2Fvms", "/api/backups/7/download"] {
      assert!(!remember_page(&mut prefs, &format!("https://proxora.home.arpa{path}")));
      assert_eq!(prefs.last_page_url.as_deref(), Some(page));
    }
  }

  #[test]
  fn nothing_is_remembered_without_a_server() {
    let mut prefs = Prefs::default();
    assert!(!remember_page(&mut prefs, "https://proxora.home.arpa/vms"));
    assert_eq!(prefs.last_page_url, None);
  }
}
