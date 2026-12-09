//! Runs the real main.lua, feeds it events and renders its draw list into a frame buffer.
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use viewer::host::{self, Args, HostState};
use viewer::loader::{Loader, Status};
use viewer::render::{run_draw_ops, Renderer};

const W: usize = 960;
const H: usize = 600;

struct Rig {
    lua: mlua::Lua,
    state: Rc<RefCell<HostState>>,
    renderer: Renderer,
    frame: Vec<u32>,
}

impl Rig {
    fn new(path: &Path, config: &Path) -> Rig {
        let state = Rc::new(RefCell::new(HostState::new(Loader::new(2, 256 << 20, || {}))));
        state.borrow_mut().window_size = (W as u32, H as u32);
        let args = Args {
            path: Some(path.to_string_lossy().into_owned()),
            config_dir: Some(config.to_string_lossy().into_owned()),
            ..Args::default()
        };
        let lua_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("lua");
        let lua = host::new_lua(state.clone(), &args, &lua_dir).unwrap();
        host::run_main(&lua, &lua_dir).unwrap();
        Rig { lua, state, renderer: Renderer::default(), frame: vec![0; W * H] }
    }

    fn key(&self, key: &str, ctrl: bool) {
        let t = self.lua.create_table().unwrap();
        t.set("key", key).unwrap();
        t.set("ctrl", ctrl).unwrap();
        let viewer: mlua::Table = self.lua.globals().get("viewer").unwrap();
        viewer.get::<mlua::Function>("on_key").unwrap().call::<()>(t).unwrap();
    }

    fn view(&self) -> Vec<PathBuf> {
        self.state.borrow().view.clone()
    }

    /// Wait for the decoder, then render image + Lua overlay like the window does.
    fn render(&mut self) {
        let (view, invert, loader) = {
            let st = self.state.borrow();
            (st.view.clone(), st.invert, st.loader.clone())
        };
        let start = Instant::now();
        while view.iter().any(|p| matches!(loader.get(p), Status::Loading)) {
            assert!(start.elapsed() < Duration::from_secs(10), "decoding timed out");
            std::thread::sleep(Duration::from_millis(5));
        }

        self.renderer.compose(&loader, &view, invert, &mut self.frame, W, H);
        let (g, ops) = host::make_draw_context(&self.lua, W as u32, H as u32).unwrap();
        let viewer: mlua::Table = self.lua.globals().get("viewer").unwrap();
        viewer.get::<mlua::Function>("on_draw").unwrap().call::<()>(g).unwrap();
        run_draw_ops(&mut self.frame, W, H, &ops.borrow());
    }

    fn dump(&self, name: &str) {
        if let Ok(dir) = std::env::var("VIEWER_DUMP_DIR") {
            let mut img = image::RgbImage::new(W as u32, H as u32);
            for (i, p) in self.frame.iter().enumerate() {
                img.put_pixel((i % W) as u32, (i / W) as u32, image::Rgb([(p >> 16) as u8, (p >> 8) as u8, *p as u8]));
            }
            img.save(Path::new(&dir).join(name)).unwrap();
        }
    }
}

fn write_pngs(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    let colours = [[200u8, 40, 40], [40, 160, 60], [50, 80, 220], [220, 180, 30]];
    for (i, c) in colours.iter().enumerate() {
        image::RgbImage::from_pixel(600, 900, image::Rgb(*c)).save(dir.join(format!("{}.png", i + 1))).unwrap();
    }
}

#[test]
fn main_lua_renders_pages_spreads_and_the_panel() {
    let root = std::env::temp_dir().join(format!("viewer-draw-{}", std::process::id()));
    let gallery = root.join("gallery");
    write_pngs(&gallery);
    let config = root.join("cfg");
    std::fs::create_dir_all(&config).unwrap();

    let mut rig = Rig::new(&gallery, &config);
    assert_eq!(rig.view(), vec![gallery.join("1.png")]);

    // single page, centred, no overlay (the panel is closed when a path was given)
    rig.render();
    assert_eq!(rig.frame[(H / 2) * W + W / 2], 0xC82828);
    rig.dump("single.png");

    rig.key("right", false);
    rig.render();
    assert_eq!(rig.frame[(H / 2) * W + W / 2], 0x28A03C);

    // double page, manga: anchor 2.png on the right, 3.png on the left
    rig.key("d", false);
    assert_eq!(rig.view(), vec![gallery.join("3.png"), gallery.join("2.png")]);
    rig.render();
    assert_eq!(rig.frame[(H / 2) * W + W / 2 - 5], 0x3250DC, "left page: 3.png");
    assert_eq!(rig.frame[(H / 2) * W + W / 2 + 5], 0x28A03C, "right page: 2.png");
    rig.dump("spread.png");

    // invert
    rig.key("i", false);
    rig.render();
    assert_eq!(rig.frame[(H / 2) * W + W / 2 + 5], !0x28A03Cu32 & 0xFFFFFF);
    rig.key("i", false);

    // panel: drawn over the top-left quarter only
    rig.key("n", false);
    rig.render();
    assert_ne!(rig.frame[10 * W + 10], 0xC82828);
    let panel_has_text = (0..H / 2).any(|y| (0..W / 2).any(|x| rig.frame[y * W + x] == 0xFFFFFF));
    assert!(panel_has_text, "panel text is drawn");
    let outside = rig.frame[(H - 40) * W + W - 40];
    assert!(outside == 0x28A03C || outside == 0 || outside == 0x3250DC, "outside the panel the image shows: {outside:x}");
    rig.dump("panel.png");

    // a prompt is drawn at the bottom
    rig.key("n", false);
    rig.key("s", false);
    rig.render();
    assert!((0..W).any(|x| rig.frame[(H - 8) * W + x] != 0 && rig.frame[(H - 8) * W + x] != 0x28A03C));
    rig.dump("prompt.png");

    std::fs::remove_dir_all(&root).unwrap();
}
