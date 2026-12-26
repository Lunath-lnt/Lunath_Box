use std::io::{self, Write};
use std::sync::Arc;
use std::time::Duration;

use lunathbox_lib::lan_transfer::{
    send_lan_file_native, set_headless_event_sink, start_receive_headless, stop_receive,
};

fn write_line(line: &str) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{}", line);
    let _ = out.flush();
}

fn arg_value(args: &[String], flag: &str) -> Option<String> {
    args.windows(2)
        .find(|pair| pair[0] == flag)
        .map(|pair| pair[1].clone())
}

fn usage() -> ! {
    write_line("Usage: lan_peer_cli serve --dir <receive_dir> --code <CODE> --port <port> [--duration-sec N]");
    write_line("   or: lan_peer_cli send --file <path> --to <ip:port> --code <CODE> [--conflict rename|skip|error]");
    std::process::exit(2);
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        usage();
    }
    match args[1].as_str() {
        "serve" => {
            let (Some(dir), Some(code)) = (arg_value(&args, "--dir"), arg_value(&args, "--code")) else {
                usage();
            };
            let port: u16 = arg_value(&args, "--port")
                .and_then(|v| v.parse().ok())
                .unwrap_or(52712);
            let duration_sec: u64 = arg_value(&args, "--duration-sec")
                .and_then(|v| v.parse().ok())
                .unwrap_or(120);

            let sink = Arc::new(|line: &str| {
                write_line(line);
            });
            set_headless_event_sink(sink);

            match start_receive_headless(&dir, Some(code), port).await {
                Ok(status) => {
                    write_line(&format!("BOUND_PORT={}", status.port));
                    write_line(&format!(
                        "LISTEN_JSON={}",
                        serde_json::json!({
                            "ok": true,
                            "port": status.port,
                            "receive_dir": status.receive_dir,
                            "protocol": status.protocol,
                        })
                    ));
                    tokio::time::sleep(Duration::from_secs(duration_sec)).await;
                    let _ = stop_receive();
                    write_line("EXIT_REASON=duration_elapsed");
                    write_line("DONE=1");
                }
                Err(e) => {
                    write_line(&format!(
                        "LISTEN_JSON={}",
                        serde_json::json!({"ok": false, "error": e})
                    ));
                    std::process::exit(1);
                }
            }
        }
        "send" => {
            let (Some(file), Some(peer), Some(code)) = (
                arg_value(&args, "--file"),
                arg_value(&args, "--to"),
                arg_value(&args, "--code"),
            ) else {
                usage();
            };
            let conflict = arg_value(&args, "--conflict").unwrap_or_else(|| "rename".to_string());
            match send_lan_file_native(None, &file, &peer, &code, Some(&conflict)).await {
                Ok(r) => {
                    write_line(&format!(
                        "SEND_JSON={}",
                        serde_json::json!({
                            "ok": true,
                            "bytes": r.bytes_transferred,
                            "size": r.size,
                            "sha256": r.sha256,
                            "resumed_from": r.resumed_from,
                            "elapsed_ms": r.duration_ms,
                            "mbps": r.speed_mbps,
                            "skipped": r.skipped,
                            "target_name": r.target_name,
                            "error": null,
                        })
                    ));
                }
                Err(e) => {
                    write_line(&format!(
                        "SEND_JSON={}",
                        serde_json::json!({
                            "ok": false,
                            "bytes": 0,
                            "elapsed_ms": 0,
                            "mbps": 0.0,
                            "error": e,
                        })
                    ));
                    std::process::exit(1);
                }
            }
        }
        _ => usage(),
    }
}
