#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::Duration,
};

use tauri::{Manager, RunEvent};

struct Sidecar(Mutex<Option<Child>>);

fn app_home() -> PathBuf {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = home.join("AutonomousAgent");
    let _ = fs::create_dir_all(dir.join("workspace"));
    let _ = fs::create_dir_all(dir.join("data"));
    dir
}

fn sidecar_bin() -> PathBuf {
    let mut p = std::env::current_exe().expect("current exe");
    p.pop();
    p.push("agent-server");
    #[cfg(windows)]
    p.set_extension("exe");
    p
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|listener| listener.local_addr().ok().map(|addr| addr.port()))
        .unwrap_or(8765)
}

fn health_ok(port: u16) -> bool {
    let addr = match format!("127.0.0.1:{port}").parse() {
        Ok(addr) => addr,
        Err(_) => return false,
    };
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_secs(1)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let req = format!(
        "GET /health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = Vec::new();
    let _ = stream.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    text.contains("200") && text.contains("ok")
}

fn wait_health(port: u16) -> bool {
    for _ in 0..75 {
        if health_ok(port) {
            return true;
        }
        thread::sleep(Duration::from_millis(200));
    }
    false
}

fn spawn_sidecar(port: u16) -> Result<Child, String> {
    let home = app_home();
    let bin = sidecar_bin();
    if !bin.is_file() {
        return Err(format!("missing server at {}", bin.display()));
    }
    let log = fs::File::create(home.join("data/app.log")).map_err(|e| e.to_string())?;
    let err = log.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&bin);
    cmd.current_dir(&home)
        .env("APP_PORT", port.to_string())
        .env("PORT", port.to_string())
        .env("AGENT_STATE", home.join("data"))
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(err));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn().map_err(|e| format!("could not start the server: {e}"))
}

fn kill_sidecar(state: &Sidecar) {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            let port = free_port();
            match spawn_sidecar(port) {
                Ok(child) => {
                    app.manage(Sidecar(Mutex::new(Some(child))));
                    if wait_health(port) {
                        if let Some(window) = app.get_webview_window("main") {
                            let url = format!("http://127.0.0.1:{port}/");
                            let _ = window.eval(&format!("window.location.replace('{url}')"));
                        }
                    } else if let Some(window) = app.get_webview_window("main") {
                        let _ = window.eval(
                            "document.body.textContent='The assistant could not start. See AutonomousAgent/data/app.log.';",
                        );
                    }
                }
                Err(err) => {
                    eprintln!("{err}");
                    if let Some(window) = app.get_webview_window("main") {
                        let safe = err.replace('\\', "\\\\").replace('\'', "\\'");
                        let _ = window.eval(&format!("document.body.textContent='{safe}';"));
                    }
                    app.manage(Sidecar(Mutex::new(None)));
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting Autonomous Agent")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
                if let Some(state) = app.try_state::<Sidecar>() {
                    kill_sidecar(state.inner());
                }
            }
        });
}
