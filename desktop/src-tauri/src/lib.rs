mod legacy_install;
mod prefs;
mod titlebar;
mod url_util;

use prefs::Prefs;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};
use tauri::{Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;
use url_util::{is_restorable_page, is_setup_url, normalize_server_url, same_origin};

struct AppState {
  prefs: Mutex<Prefs>,
  /// Open the saved server once setup has loaded, so setup can report a server that never answers.
  open_saved_server: AtomicBool,
  /// WebView2 reads browser arguments only when it starts, so remember what this process launched with.
  #[cfg(windows)]
  webview_insecure: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PrefsDto {
  server_url: Option<String>,
  allow_insecure_tls: bool,
  legacy_install: Option<legacy_install::LegacyInstallHint>,
  app_version: String,
  os: &'static str,
}

// Tauri serves bundled pages from http://tauri.localhost on Windows/Android and tauri://localhost elsewhere.
#[cfg(any(windows, target_os = "android"))]
const SETUP_URL: &str = "http://tauri.localhost/index.html";
#[cfg(not(any(windows, target_os = "android")))]
const SETUP_URL: &str = "tauri://localhost/index.html";

#[cfg(windows)]
const BASE_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
#[cfg(target_os = "macos")]
const BASE_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
#[cfg(not(any(windows, target_os = "macos")))]
const BASE_UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/// wry's own WebView2 switches; passing additional_browser_args replaces them, so repeat them.
#[cfg(windows)]
const WEBVIEW2_DEFAULT_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// Set for the process started by a TLS-setting restart (Windows only).
#[cfg(windows)]
const RESTART_ENV: &str = "PROXORA_DESKTOP_RESTARTED";

fn setup_nav_url() -> Url {
  Url::parse(SETUP_URL).expect("setup url")
}

fn setup_nav_url_with_error(code: &str) -> Url {
  let mut url = setup_nav_url();
  url.query_pairs_mut().append_pair("error", code);
  url
}

fn is_webview_error_url(url: &str) -> bool {
  let lower = url.to_ascii_lowercase();
  lower.starts_with("chrome-error:")
    || lower.starts_with("edge-error:")
    || lower.contains("chromewebdata")
    || lower.starts_with("about:neterror")
    || lower.starts_with("data:text/html,chromewebdata")
}

/// Fallback channel when the current document has no valid Origin (WebView error pages).
/// Titlebar uses `proxora-desktop://action` so Rust can handle it without IPC.
fn handle_desktop_scheme(app: &tauri::AppHandle, url: &str) -> bool {
  let Ok(parsed) = Url::parse(url) else {
    return false;
  };
  if parsed.scheme() != "proxora-desktop" {
    return false;
  }
  let action = parsed.host_str().unwrap_or("").to_ascii_lowercase();
  match action.as_str() {
    "change-server" => {
      let _ = clear_server_internal(app);
    }
    "check-updates" => {
      spawn_update_check(app, true);
    }
    "install-update" => {
      install_update(app.clone());
    }
    "reload" => {
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.reload();
      }
    }
    "minimize" => {
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.minimize();
      }
    }
    "toggle-maximize" => {
      if let Some(window) = app.get_webview_window("main") {
        if window.is_maximized().unwrap_or(false) {
          let _ = window.unmaximize();
        } else {
          let _ = window.maximize();
        }
      }
    }
    "close" => {
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.close();
      }
    }
    "start-dragging" => {
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.start_dragging();
      }
    }
    _ => {}
  }
  true
}

fn navigate_main(app: &tauri::AppHandle, target: Url) -> Result<(), String> {
  let window = app
    .get_webview_window("main")
    .ok_or_else(|| "Main window missing".to_string())?;
  window.navigate(target).map_err(|e| e.to_string())
}

fn open_server(app: &tauri::AppHandle, server_url: &str, last_page: Option<&str>) -> Result<(), String> {
  let target = last_page
    .filter(|page| is_restorable_page(page, server_url))
    .unwrap_or(server_url);
  let parsed = Url::parse(target).map_err(|e| e.to_string())?;
  navigate_main(app, parsed)
}

fn eval_main(app: &tauri::AppHandle, js: &str) {
  if let Some(window) = app.get_webview_window("main") {
    let _ = window.eval(js);
  }
}

fn emit_update_event(app: &tauri::AppHandle, detail: serde_json::Value) {
  // Mirror onto ProxoraDesktop and dispatch a CustomEvent the titlebar listens to.
  let js = format!(
    r#"(function(d){{try{{window.ProxoraDesktop=Object.assign(window.ProxoraDesktop||{{}},{{lastUpdate:d}});}}catch(e){{}}try{{window.dispatchEvent(new CustomEvent('proxora-update',{{detail:d}}));}}catch(e){{}}}})({detail});"#,
    detail = detail
  );
  eval_main(app, &js);
}

/// What an update check reports. Checking never installs; that is `run_update_install`.
fn check_report(outcome: Result<Option<UpdateOffer>, String>, interactive: bool) -> Option<serde_json::Value> {
  match outcome {
    Ok(Some(offer)) => Some(offer.report()),
    // The startup check stays silent unless there is something to install.
    _ if !interactive => None,
    Ok(None) => Some(serde_json::json!({ "status": "upToDate" })),
    Err(message) => Some(error_report(&message)),
  }
}

fn error_report(message: &str) -> serde_json::Value {
  serde_json::json!({ "status": "error", "message": message })
}

struct UpdateOffer {
  version: String,
  package: Option<&'static str>,
  installable: bool,
}

impl UpdateOffer {
  fn new(update: &Update) -> Self {
    let package = installed_package();
    Self {
      version: update.version.clone(),
      package,
      installable: is_installable(package, update.download_url.path()),
    }
  }

  fn report(&self) -> serde_json::Value {
    let status = if self.installable { "available" } else { "manual" };
    serde_json::json!({ "status": status, "version": self.version, "package": self.package })
  }
}

/// .deb/.rpm installs can only be replaced by a signed package of the same type. Without one the
/// updater would fetch the AppImage and fail.
fn is_installable(package: Option<&str>, download_path: &str) -> bool {
  package.is_none_or(|ext| download_path.to_ascii_lowercase().ends_with(&format!(".{ext}")))
}

/// Package type of this install, if the system package manager owns it.
#[cfg(target_os = "linux")]
fn installed_package() -> Option<&'static str> {
  use tauri::utils::{config::BundleType, platform::bundle_type};
  match bundle_type() {
    Some(BundleType::Deb) => Some("deb"),
    Some(BundleType::Rpm) => Some("rpm"),
    _ => None,
  }
}

#[cfg(not(target_os = "linux"))]
fn installed_package() -> Option<&'static str> {
  None
}

async fn fetch_update(app: &tauri::AppHandle) -> Result<Option<Update>, String> {
  let updater = app.updater().map_err(|e| e.to_string())?;
  updater.check().await.map_err(|e| e.to_string())
}

fn spawn_update_check(app: &tauri::AppHandle, interactive: bool) {
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    let outcome = fetch_update(&app).await.map(|found| found.as_ref().map(UpdateOffer::new));
    if let Some(report) = check_report(outcome, interactive) {
      emit_update_event(&app, report);
    }
  });
}

/// Only the native menu event can authorize an install and restart.
fn spawn_update_install(app: &tauri::AppHandle) {
  static INSTALLING: AtomicBool = AtomicBool::new(false);
  if INSTALLING.swap(true, Ordering::SeqCst) {
    return;
  }
  let app = app.clone();
  tauri::async_runtime::spawn(async move {
    let report = run_update_install(&app).await.unwrap_or_else(|message| error_report(&message));
    emit_update_event(&app, report);
    INSTALLING.store(false, Ordering::SeqCst);
  });
}

/// Restarts on success, so it only returns when nothing was installed.
async fn run_update_install(app: &tauri::AppHandle) -> Result<serde_json::Value, String> {
  let Some(update) = fetch_update(app).await? else {
    return Ok(serde_json::json!({ "status": "upToDate" }));
  };
  let offer = UpdateOffer::new(&update);
  if !offer.installable {
    return Ok(offer.report());
  }
  emit_update_event(
    app,
    serde_json::json!({ "status": "downloading", "version": offer.version }),
  );
  update
    .download_and_install(|_, _| {}, || {})
    .await
    .map_err(|e| e.to_string())?;
  emit_update_event(
    app,
    serde_json::json!({ "status": "installed", "version": offer.version }),
  );
  app.restart()
}

#[tauri::command]
fn get_prefs(state: State<'_, AppState>) -> PrefsDto {
  let prefs = state.prefs.lock().expect("prefs lock");
  PrefsDto {
    server_url: prefs.server_url.clone(),
    allow_insecure_tls: prefs.allow_insecure_tls,
    legacy_install: legacy_install::detect(),
    app_version: env!("CARGO_PKG_VERSION").to_string(),
    os: std::env::consts::OS,
  }
}

/// Returns true when the app restarts to apply the TLS setting (Windows).
#[tauri::command]
fn save_server(
  app: tauri::AppHandle,
  state: State<'_, AppState>,
  url: String,
  allow_insecure_tls: bool,
) -> Result<bool, String> {
  let normalized = normalize_server_url(&url)?;
  let mut prefs = state.prefs.lock().expect("prefs lock");
  let changed = prefs.server_url.as_deref() != Some(normalized.as_str());
  if changed {
    prefs::clear_session_fields(&mut prefs);
  }
  prefs.server_url = Some(normalized.clone());
  prefs.allow_insecure_tls = allow_insecure_tls;
  prefs::save(&prefs)?;
  drop(prefs);
  #[cfg(windows)]
  if allow_insecure_tls != state.webview_insecure {
    // The new process opens the saved server with matching WebView2 arguments.
    std::env::set_var(RESTART_ENV, "1");
    app.request_restart();
    return Ok(true);
  }
  apply_tls_policy(&app, allow_insecure_tls);
  open_server(&app, &normalized, None)?;
  Ok(false)
}

#[tauri::command]
fn clear_server(app: tauri::AppHandle) -> Result<(), String> {
  clear_server_internal(&app)
}

#[tauri::command]
fn check_for_updates(app: tauri::AppHandle) {
  spawn_update_check(&app, true);
}

// Both the WebView and the fallback URL scheme can request confirmation.
// A remote page must never be able to confirm the restart on its own.
struct InstallMenu(tauri::menu::Menu<tauri::Wry>);

#[tauri::command]
fn install_update(app: tauri::AppHandle) {
  if let Some(window) = app.get_webview_window("main") {
    let menu = app.state::<InstallMenu>();
    if let Err(error) = window.popup_menu(&menu.0) {
      emit_update_event(&app, error_report(&error.to_string()));
    }
  }
}

#[tauri::command]
fn desktop_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
  window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_toggle_maximize(window: tauri::WebviewWindow) -> Result<bool, String> {
  let maximized = window.is_maximized().map_err(|e| e.to_string())?;
  if maximized {
    window.unmaximize().map_err(|e| e.to_string())?;
  } else {
    window.maximize().map_err(|e| e.to_string())?;
  }
  window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_close(window: tauri::WebviewWindow) -> Result<(), String> {
  window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
  window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_is_maximized(window: tauri::WebviewWindow) -> Result<bool, String> {
  window.is_maximized().map_err(|e| e.to_string())
}

fn clear_server_internal(app: &tauri::AppHandle) -> Result<(), String> {
  let state = app.state::<AppState>();
  let mut prefs = state.prefs.lock().expect("prefs lock");
  prefs.server_url = None;
  prefs.allow_insecure_tls = false;
  prefs::clear_session_fields(&mut prefs);
  prefs::save(&prefs)?;
  drop(prefs);
  apply_tls_policy(app, false);
  navigate_main(app, setup_nav_url())
}

fn build_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
  let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?;
  let change = MenuItem::with_id(app, "change_server", "Change server…", true, None::<&str>)?;
  let updates = MenuItem::with_id(app, "check_updates", "Check for updates…", true, None::<&str>)?;
  let sep = PredefinedMenuItem::separator(app)?;
  let quit = PredefinedMenuItem::quit(app, Some("Quit"))?;
  #[cfg(not(target_os = "macos"))]
  let proxora = SubmenuBuilder::new(app, "Proxora")
    .item(&reload)
    .item(&change)
    .item(&updates)
    .item(&sep)
    .item(&quit)
    .build()?;
  // The first macOS submenu is the app menu, which users expect to offer Hide (Cmd+H) as well.
  #[cfg(target_os = "macos")]
  let proxora = SubmenuBuilder::new(app, "Proxora")
    .item(&reload)
    .item(&change)
    .item(&updates)
    .item(&sep)
    .hide()
    .hide_others()
    .show_all()
    .separator()
    .item(&quit)
    .build()?;
  let menu = MenuBuilder::new(app).item(&proxora);
  // macOS routes Cmd+C/V/X/A/Z through the Edit menu; without it the WebView ignores them.
  #[cfg(target_os = "macos")]
  let menu = {
    let edit = SubmenuBuilder::new(app, "Edit")
      .undo()
      .redo()
      .separator()
      .cut()
      .copy()
      .paste()
      .select_all()
      .build()?;
    // Gives the frameless window Cmd+M and the usual Window menu entries.
    let window = SubmenuBuilder::new(app, "Window")
      .minimize()
      .maximize()
      .fullscreen()
      .separator()
      .close_window()
      .build()?;
    menu.item(&edit).item(&window)
  };
  menu.build()
}

/// WebKitGTK can switch certificate checking at runtime (Windows needs a restart, macOS cannot skip it).
#[cfg(target_os = "linux")]
fn apply_tls_policy(app: &tauri::AppHandle, allow: bool) {
  let Some(window) = app.get_webview_window("main") else {
    return;
  };
  let _ = window.with_webview(move |webview| {
    use webkit2gtk::{TLSErrorsPolicy, WebViewExt, WebsiteDataManagerExt};
    if let Some(manager) = webview.inner().website_data_manager() {
      manager.set_tls_errors_policy(if allow {
        TLSErrorsPolicy::Ignore
      } else {
        TLSErrorsPolicy::Fail
      });
    }
  });
}

#[cfg(not(target_os = "linux"))]
fn apply_tls_policy(_app: &tauri::AppHandle, _allow: bool) {}

/// WebKitGTK shows its own error page for unreachable servers and certificate failures,
/// which has no titlebar and no way back. Send those loads to setup with a reason instead.
#[cfg(target_os = "linux")]
fn attach_load_failed_hook(window: &tauri::WebviewWindow) {
  let _ = window.with_webview(|webview| {
    use webkit2gtk::{gio, glib, NetworkError, PolicyError, WebViewExt};
    webview.inner().connect_load_failed(|view, _event, failing_uri, error| {
      // Policy errors come from navigations we cancelled ourselves (external links, downloads).
      if is_setup_url(failing_uri)
        || failing_uri.starts_with("proxora-desktop:")
        || error.kind::<PolicyError>().is_some()
        || error.matches(NetworkError::Cancelled)
        || error.matches(gio::IOErrorEnum::Cancelled)
      {
        return false;
      }
      let code = if error.kind::<gio::TlsError>().is_some() {
        "tls"
      } else {
        "unreachable"
      };
      let view = view.clone();
      glib::idle_add_local_once(move || {
        view.load_uri(setup_nav_url_with_error(code).as_str());
      });
      true
    });
  });
}

#[cfg(not(target_os = "linux"))]
fn attach_load_failed_hook(_window: &tauri::WebviewWindow) {}

/// Right after a restart the old WebView2 browser process can still hold the profile with the
/// previous arguments, and WebView2 refuses to start with different ones until it exits.
#[cfg(windows)]
fn wait_after_tls_restart() {
  if std::env::var_os(RESTART_ENV).is_some() {
    std::env::remove_var(RESTART_ENV);
    std::thread::sleep(std::time::Duration::from_millis(2000));
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  #[cfg(windows)]
  wait_after_tls_restart();
  let initial = prefs::load();
  let has_server = initial.server_url.is_some();
  #[cfg(windows)]
  let webview_insecure = initial.allow_insecure_tls;

  tauri::Builder::default()
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .manage(AppState {
      prefs: Mutex::new(initial),
      open_saved_server: AtomicBool::new(has_server),
      #[cfg(windows)]
      webview_insecure,
    })
    .invoke_handler(tauri::generate_handler![
      get_prefs,
      save_server,
      clear_server,
      check_for_updates,
      install_update,
      desktop_minimize,
      desktop_toggle_maximize,
      desktop_close,
      desktop_start_dragging,
      desktop_is_maximized
    ])
    .setup(|app| {
      let handle = app.handle().clone();
      // Native menu remains available when WebView error pages break IPC Origin checks.
      let menu = build_menu(&handle)?;
      app.set_menu(menu)?;
      let confirmation = MenuBuilder::new(&handle)
        .text("cancel_install", "Cancel")
        .text("confirm_install", "Install update and restart Proxora")
        .build()?;
      app.manage(InstallMenu(confirmation));

      let prefs = app.state::<AppState>().prefs.lock().expect("prefs lock").clone();

      let app_version = env!("CARGO_PKG_VERSION");
      // Per-OS base so the web UI recognises the real platform (e.g. for client downloads).
      let desktop_ua = format!("{BASE_UA} ProxoraDesktop/{app_version}");
      // Injected into every page (including the remote Proxora UI) so web code can
      // open external https links without relying on window.open.
      let desktop_bridge = format!(
        r#"window.ProxoraDesktop=Object.assign(window.ProxoraDesktop||{{}},{{version:{version:?},openExternal:function(u){{try{{window.location.assign(String(u||""));}}catch(e){{}}}}}});"#,
        version = app_version
      );

      #[allow(unused_mut)]
      let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Proxora")
        .inner_size(1280.0, 800.0)
        .min_inner_size(900.0, 600.0)
        .resizable(true)
        .decorations(false)
        .shadow(true)
        .center()
        .user_agent(&desktop_ua)
        .initialization_script(titlebar::TITLEBAR_BOOTSTRAP)
        .initialization_script_for_all_frames(&desktop_bridge)
        .on_page_load({
          let handle = handle.clone();
          move |window, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
              return;
            }
            let url = payload.url().to_string();
            if is_setup_url(&url) {
              let state = handle.state::<AppState>();
              if state.open_saved_server.swap(false, Ordering::SeqCst) {
                let prefs = state.prefs.lock().expect("prefs lock").clone();
                if let Some(server) = prefs.server_url.as_deref() {
                  // Setup shows "Connecting…" and a timeout: macOS keeps this page when the server never loads.
                  let _ = window.eval(format!(
                    "window.dispatchEvent(new CustomEvent('proxora-connecting',{{detail:{{url:{}}}}}));",
                    serde_json::json!(server)
                  ));
                  let _ = open_server(&handle, server, prefs.last_page_url.as_deref());
                }
              }
              return;
            }
            if !is_webview_error_url(&url) {
              return;
            }
            // Error pages (DNS/TLS/offline) have no valid Origin → IPC dies.
            // Bounce back to setup so the user can change server / retry.
            let target = setup_nav_url_with_error("unreachable");
            let _ = window.navigate(target);
          }
        })
        .on_navigation({
          let handle = handle.clone();
          move |url| {
            let url = url.to_string();
            if handle_desktop_scheme(&handle, &url) {
              return false;
            }
            if is_setup_url(&url) {
              return true;
            }
            if is_webview_error_url(&url) {
              // Allow the browser error document briefly; on_page_load redirects to setup.
              return true;
            }
            let state = handle.state::<AppState>();
            let mut prefs = state.prefs.lock().expect("prefs lock");
            let Some(server) = prefs.server_url.as_deref() else {
              return false;
            };
            if same_origin(&url, server) {
              if prefs::remember_page(&mut prefs, &url) {
                let _ = prefs::save(&prefs);
              }
              return true;
            }
            drop(prefs);
            let _ = handle.opener().open_url(url, None::<&str>);
            false
          }
        });

      #[cfg(windows)]
      if prefs.allow_insecure_tls {
        builder = builder.additional_browser_args(&format!(
          "{WEBVIEW2_DEFAULT_ARGS} --ignore-certificate-errors"
        ));
      }

      let window = builder.build()?;
      attach_load_failed_hook(&window);
      apply_tls_policy(&handle, prefs.allow_insecure_tls);

      // Quiet background check a few seconds after launch. It reports a new version, nothing more.
      let update_handle = handle.clone();
      std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        spawn_update_check(&update_handle, false);
      });

      Ok(())
    })
    .on_menu_event(|app, event| match event.id().as_ref() {
      "reload" => {
        if let Some(window) = app.get_webview_window("main") {
          let _ = window.reload();
        }
      }
      "change_server" => {
        let _ = clear_server_internal(app);
      }
      "confirm_install" => spawn_update_install(app),
      "check_updates" => {
        spawn_update_check(app, true);
      }
      _ => {}
    })
    .run(tauri::generate_context!())
    .expect("error while running Proxora desktop");
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn setup_url_is_recognised_as_setup() {
    assert!(is_setup_url(SETUP_URL));
    let with_error = setup_nav_url_with_error("tls");
    assert!(is_setup_url(with_error.as_str()));
    assert_eq!(with_error.query(), Some("error=tls"));
  }

  #[test]
  fn user_agent_keeps_desktop_marker() {
    let ua = format!("{BASE_UA} ProxoraDesktop/{}", env!("CARGO_PKG_VERSION"));
    assert!(ua.starts_with("Mozilla/5.0 ("));
    assert!(ua.ends_with(&format!("ProxoraDesktop/{}", env!("CARGO_PKG_VERSION"))));
  }

  fn offer(package: Option<&'static str>, installable: bool) -> UpdateOffer {
    UpdateOffer { version: "9.9.9".into(), package, installable }
  }

  fn status(report: Option<serde_json::Value>) -> Option<String> {
    report.map(|r| r["status"].as_str().unwrap().to_string())
  }

  #[test]
  fn quiet_check_only_speaks_up_for_a_new_version() {
    assert_eq!(check_report(Ok(None), false), None);
    assert_eq!(check_report(Err("offline".into()), false), None);
    let report = check_report(Ok(Some(offer(None, true))), false).unwrap();
    assert_eq!(report["status"], "available");
    assert_eq!(report["version"], "9.9.9");
  }

  #[test]
  fn requested_check_always_answers() {
    assert_eq!(status(check_report(Ok(None), true)).as_deref(), Some("upToDate"));
    assert_eq!(status(check_report(Ok(Some(offer(None, true))), true)).as_deref(), Some("available"));
    let failed = check_report(Err("offline".into()), true).unwrap();
    assert_eq!(failed["status"], "error");
    assert_eq!(failed["message"], "offline");
  }

  #[test]
  fn package_installs_need_a_package_of_the_same_type() {
    assert!(is_installable(None, "/v9/Proxora_9.9.9_amd64.AppImage"));
    assert!(is_installable(Some("deb"), "/v9/Proxora_9.9.9_amd64.DEB"));
    assert!(!is_installable(Some("deb"), "/v9/Proxora_9.9.9_amd64.AppImage"));
    assert!(!is_installable(Some("rpm"), "/v9/Proxora_9.9.9_amd64.deb"));
    let report = check_report(Ok(Some(offer(Some("deb"), false))), false).unwrap();
    assert_eq!(report["status"], "manual");
    assert_eq!(report["package"], "deb");
  }
}
