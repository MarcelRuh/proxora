use url::Url;

/// Normalize a user-entered Proxora URL (same rules as the Android client).
pub fn normalize_server_url(raw: &str) -> Result<String, String> {
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return Err("URL required".into());
  }
  let with_scheme = if trimmed.contains("://") {
    trimmed.to_string()
  } else {
    format!("https://{trimmed}")
  };
  let uri = Url::parse(&with_scheme).map_err(|_| "Invalid URL".to_string())?;
  let scheme = uri.scheme().to_ascii_lowercase();
  if scheme != "http" && scheme != "https" {
    return Err("Only http and https are allowed".into());
  }
  if !uri.username().is_empty() || uri.password().is_some() {
    return Err("URL must not include credentials".into());
  }
  let host = uri
    .host_str()
    .map(|h| h.trim().trim_matches('.'))
    .filter(|h| !h.is_empty())
    .ok_or_else(|| "Host required".to_string())?;
  let port = uri
    .port()
    .map(|p| format!(":{p}"))
    .unwrap_or_default();
  let path = uri.path().trim_end_matches('/');
  let path = if path.is_empty() || path == "/" {
    String::new()
  } else {
    path.to_string()
  };
  Ok(format!("{scheme}://{host}{port}{path}"))
}

pub fn same_origin(a: &str, b: &str) -> bool {
  let Ok(ua) = Url::parse(a) else {
    return false;
  };
  let Ok(ub) = Url::parse(b) else {
    return false;
  };
  ua.scheme() == ub.scheme()
    && ua.host() == ub.host()
    && ua.port_or_known_default() == ub.port_or_known_default()
}

/// A page worth reopening on the next start. API and download URLs would show raw data instead of the
/// app, and the login page is where an expired session lands, not where the user was.
pub fn is_restorable_page(url: &str, server_url: &str) -> bool {
  if !same_origin(url, server_url) {
    return false;
  }
  let (Ok(page), Ok(server)) = (Url::parse(url), Url::parse(server_url)) else {
    return false;
  };
  let path = path_segments(&page);
  // The server URL may carry a base path, but the app can also redirect to the origin root.
  let below_base = path.strip_prefix(path_segments(&server).as_slice());
  let is_page = |p: &[String]| !matches!(p.first().map(String::as_str), Some("api" | "login"));
  is_page(&path)
    && below_base.is_none_or(is_page)
    && !matches!(path.last().map(String::as_str), Some("download" | "downloads"))
}

fn path_segments(url: &Url) -> Vec<String> {
  url
    .path()
    .split('/')
    .filter(|s| !s.is_empty())
    .map(str::to_ascii_lowercase)
    .collect()
}

pub fn is_setup_url(url: &str) -> bool {
  let Ok(u) = Url::parse(url) else {
    return false;
  };
  match u.scheme() {
    "tauri" | "asset" => true,
    "http" | "https" => matches!(
      u.host_str(),
      Some("localhost") | Some("tauri.localhost") | Some("ipc.localhost")
    ),
    _ => false,
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn adds_https_and_strips_slash() {
    assert_eq!(
      normalize_server_url("proxora.home.arpa/").unwrap(),
      "https://proxora.home.arpa"
    );
  }

  #[test]
  fn keeps_http_and_port() {
    assert_eq!(
      normalize_server_url("http://192.168.1.10:3000").unwrap(),
      "http://192.168.1.10:3000"
    );
  }

  #[test]
  fn rejects_credentials() {
    assert!(normalize_server_url("https://u:p@host").is_err());
  }

  const SERVER: &str = "https://proxora.home.arpa";

  #[test]
  fn app_pages_are_restorable() {
    for path in [
      "",
      "/",
      "/dashboard?tab=storage#disks",
      "/vms/pve1/100/console",
      "/containers/pve1/101/files",
      "/settings/api",
      "/apiary",
      "/login-history",
    ] {
      assert!(is_restorable_page(&format!("{SERVER}{path}"), SERVER), "{path}");
    }
  }

  #[test]
  fn api_download_and_login_urls_are_not_restorable() {
    for path in [
      "/api",
      "/api/backups/7/download",
      "/API/hosts",
      "//api/hosts",
      "/login",
      "/login/?next=%2Fvms",
      "/files/download",
      "/downloads/",
    ] {
      assert!(!is_restorable_page(&format!("{SERVER}{path}"), SERVER), "{path}");
    }
    assert!(!is_restorable_page("https://other.home.arpa/dashboard", SERVER));
    assert!(!is_restorable_page("not a url", SERVER));
  }

  #[test]
  fn base_path_is_ignored_when_judging_a_page() {
    let server = "https://home.arpa/proxora";
    assert!(is_restorable_page("https://home.arpa/proxora/dashboard", server));
    assert!(!is_restorable_page("https://home.arpa/proxora/login?next=/", server));
    assert!(!is_restorable_page("https://home.arpa/proxora/api/hosts", server));
    assert!(!is_restorable_page("https://home.arpa/login", server));
  }

  #[test]
  fn setup_hosts() {
    assert!(is_setup_url("http://tauri.localhost/index.html"));
    assert!(is_setup_url("tauri://localhost/index.html"));
    assert!(is_setup_url("tauri://localhost/index.html?error=unreachable"));
    assert!(!is_setup_url("http://192.168.1.10:3000/"));
  }
}
