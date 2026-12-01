use bubblefish_typst_renderer::{Renderer, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES};
use std::{
    io::{self, Read, Write},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::ipc::{InvokeBody, Request, Response};

pub const WORKER_ARG: &str = "--bubblefish-typst-worker";
const RENDER_TIMEOUT: Duration = Duration::from_secs(6);

fn read_frame(reader: &mut impl Read, limit: usize) -> io::Result<Option<Vec<u8>>> {
    let mut size = [0; 4];
    if reader.read(&mut size[..1])? == 0 {
        return Ok(None);
    }
    reader.read_exact(&mut size[1..])?;
    let length = u32::from_le_bytes(size) as usize;
    if length > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Typst IPC frame is too large",
        ));
    }
    let mut bytes = vec![0; length];
    reader.read_exact(&mut bytes)?;
    Ok(Some(bytes))
}

fn write_frame(writer: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    writer.write_all(&(bytes.len() as u32).to_le_bytes())?;
    writer.write_all(bytes)?;
    writer.flush()
}

pub fn worker_main() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut renderer = Renderer::default();
    while let Some(request) = read_frame(&mut input, MAX_REQUEST_BYTES)? {
        write_frame(&mut output, &renderer.render(&request))?;
    }
    Ok(())
}

type Job = (Vec<u8>, mpsc::SyncSender<io::Result<Vec<u8>>>);

struct Worker {
    child: Child,
    jobs: mpsc::SyncSender<Job>,
}

impl Worker {
    fn spawn() -> io::Result<Self> {
        let mut command = Command::new(std::env::current_exe()?);
        command
            .arg(WORKER_ARG)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn()?;
        let mut writer = child.stdin.take().expect("configured Typst stdin");
        let mut reader = child.stdout.take().expect("configured Typst stdout");
        let (jobs, pending) = mpsc::sync_channel::<Job>(1);
        let worker = Self { child, jobs };
        thread::Builder::new()
            .name("bubblefish-typst-ipc".into())
            .spawn(move || {
                for (request, reply) in pending {
                    let result = write_frame(&mut writer, &request).and_then(|()| {
                        read_frame(&mut reader, MAX_RESPONSE_BYTES)?.ok_or_else(|| {
                            io::Error::new(io::ErrorKind::UnexpectedEof, "Typst renderer exited")
                        })
                    });
                    let failed = result.is_err();
                    let _ = reply.send(result);
                    if failed {
                        break;
                    }
                }
            })?;
        Ok(worker)
    }

    fn render(&self, request: Vec<u8>) -> Result<Vec<u8>, String> {
        let (reply, response) = mpsc::sync_channel(1);
        self.jobs
            .send((request, reply))
            .map_err(|_| "Typst renderer exited".to_string())?;
        match response.recv_timeout(RENDER_TIMEOUT) {
            Ok(Ok(bytes)) => Ok(bytes),
            Ok(Err(error)) => Err(error.to_string()),
            Err(mpsc::RecvTimeoutError::Timeout) => Err("Typst preview timed out".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err("Typst renderer exited".into()),
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct TypstState(Arc<Mutex<Option<Worker>>>);

impl TypstState {
    pub fn shutdown(&self) {
        if let Ok(mut worker) = self.0.lock() {
            worker.take();
        }
    }
}

#[tauri::command]
pub async fn typst_render(
    request: Request<'_>,
    state: tauri::State<'_, TypstState>,
) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected a binary Typst request".into());
    };
    if bytes.len() > MAX_REQUEST_BYTES {
        return Err("Typst request exceeds 96 MiB".into());
    }
    let storage = Arc::clone(&state.0);
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut worker = storage.lock().map_err(|error| error.to_string())?;
        if worker.is_none() {
            *worker = Some(Worker::spawn().map_err(|error| error.to_string())?);
        }
        let result = worker.as_ref().unwrap().render(bytes);
        if result.is_err() {
            *worker = None;
        }
        result.map(Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}
