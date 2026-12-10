# Fumino 01L Live2D viewer

Serve this directory as a static site. The model, Cubism Web Framework bundle and shaders use paths relative to the viewer, so the directory also works under a GitHub Pages project path.

```powershell
python -m http.server 8792 --bind 127.0.0.1 --directory web
```

Open `http://127.0.0.1:8792/`. GitHub Pages can publish the contents of `web/` as the site root. Publishing requires no npm install or build step.

The browser uses WebGL 2 and the [official Cubism 5.3 hosted Core](https://cubism.live2d.com/sdk-web/core/06/live2dcubismcore.min.js) with Cubism Web Framework [5-r.5](https://github.com/Live2D/CubismWebFramework/tree/5-r.5). The Core is the viewer's single external runtime request. Live2D's license notices are in [vendor/LICENSE.md](vendor/LICENSE.md).

The viewer reads both costumes, nine expressions, nine motions, blink IDs and 21 physics chains at 60 Hz. Use 和服 or 便服 to change outfits. Idle controls breath and body sway. Pointer and touch input drive head angle and gaze independently. The head and body accept taps, a mouse drag pans, and two fingers pan and pinch-zoom.
