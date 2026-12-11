use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use proxmark_studio_core::adapter::{EventSink, Pm3Event, Pm3Session};
use proxmark_studio_core::models::AppSettings;

struct TestSink {
    events: Mutex<Vec<Pm3Event>>,
}

impl TestSink {
    fn new() -> Self {
        Self {
            events: Mutex::new(Vec::new()),
        }
    }

    fn has<F: Fn(&Pm3Event) -> bool>(&self, predicate: F) -> bool {
        self.events
            .lock()
            .map(|events| events.iter().any(predicate))
            .unwrap_or(false)
    }
}

impl EventSink for TestSink {
    fn emit(&self, event: Pm3Event) {
        self.events.lock().unwrap().push(event);
    }
}

fn wait_for<F: Fn(&Pm3Event) -> bool>(sink: &TestSink, predicate: F) -> bool {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if sink.has(&predicate) {
            return true;
        }
        thread::sleep(Duration::from_millis(50));
    }
    false
}

#[test]
fn runs_commands_through_mock_client() {
    let sink = Arc::new(TestSink::new());
    let data_dir =
        std::env::temp_dir().join(format!("proxmark-studio-test-{}", std::process::id()));
    let settings = AppSettings {
        client_path: env!("CARGO_BIN_EXE_proxmark-studio-mock").to_string(),
        use_mock: true,
        ..AppSettings::default()
    };

    let session = Pm3Session::start(settings, data_dir.clone(), sink.clone())
        .expect("mock session should start");

    assert!(wait_for(&sink, |event| matches!(
        event,
        Pm3Event::State { status, .. } if status == "connected"
    )));

    let job = session.run_command("hw version").expect("run command");
    assert!(wait_for(&sink, |event| matches!(
        event,
        Pm3Event::JobFinished { id, success, .. } if *id == job && *success
    )));
    assert!(sink.has(|event| matches!(
        event,
        Pm3Event::Output { line, .. } if line.contains("PM3 GENERIC")
    )));

    let job = session.run_command("hf search").expect("run hf search");
    assert!(wait_for(&sink, |event| matches!(
        event,
        Pm3Event::JobFinished { id, success, .. } if *id == job && *success
    )));
    assert!(sink.has(|event| matches!(
        event,
        Pm3Event::Output { line, .. } if line.contains("UID:")
    )));

    session.shutdown();
    let _ = std::fs::remove_dir_all(data_dir);
}
