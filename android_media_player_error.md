# Android media player error

## Status

The movie stream works when opened directly on an Android Chrome browser, but the same movie shows a black screen when opened through the application's `/watch/:slug` route.

This was reproduced by the project owner on a real Android device. It is **not considered fixed** by desktop-browser testing or by mobile viewport emulation on macOS.

Current Docker URL:

- Mac: `http://localhost:9099`
- Android/LAN: `http://10.0.80.125:9099`

The Android device must be connected to the same LAN as the Mac, and the Mac firewall/router must allow port `9099`.

## Confirmed observations

### Direct stream URL works on Android

The owner copied the stream URL from browser developer tools and opened the `/api/.../.../stream` URL directly in Android Chrome. The movie played successfully.

Therefore the following are probably working:

- The media file exists.
- The API stream endpoint can serve the file to Android Chrome.
- HTTP byte-range streaming is sufficiently functional for native Android playback.
- The file's codec/container is playable by that Android Chrome/device combination.

### Watch route fails on Android

The same movie opened through `/watch/:slug` displays a black screen on the real Android device.

The owner also tested the Vidstack online demo on the Android device and that demo worked. The owner previously tested Plyr's online site and found it did not work, but that comparison may not be equivalent because Plyr's public demo can use an embedded YouTube/Vimeo provider rather than the same local progressive MP4 stream.

### Desktop browser works

The current Vidstack player works from the MacBook browser. Desktop verification has confirmed:

- The player mounts.
- The video element receives the `/api/movies/:id/stream?device=...` URL.
- Metadata loads.
- Playback starts after a real user click.
- Resume and progress saving work.
- Fullscreen targets the Vidstack player container.
- No external CDN request is needed.

### macOS mobile emulation is not sufficient

Chrome mobile emulation on the Mac can verify responsive layout and some touch behavior, but it does **not** reproduce the real Android Chrome media pipeline, device decoder, network path, or Android fullscreen/media restrictions.

Mobile emulation showed:

- Player box: approximately `390x844`.
- Video metadata: `readyState === 4`.
- Video duration: approximately `173.47` seconds.
- No native `HTMLMediaElement` error.
- A real emulated click on Vidstack's Play button advanced playback.

These results do not disprove the real-device failure.

## Current implementation details

The watch page currently uses:

- `@vidstack/react@1.15.6`.
- `MediaPlayer`, `MediaProvider`, `Poster`, and `DefaultVideoLayout`.
- A progressive MP4 source with an explicit MIME type:

```tsx
src={{
  src: streamUrlWithDevice(movie.id, deviceKey),
  type: "video/mp4"
}}
```

- `playsInline`.
- `load="eager"`.
- `streamType="on-demand"`.
- A relative stream URL, so the stream is normally same-origin with the page.
- App-specific resume/progress handling.
- Vidstack's poster, controls, gestures, fullscreen, PiP, speed slider, and buffering UI.

A CSS change was deployed that raises the media provider/video above Vidstack's poster layer:

```css
.player-shell [data-media-provider] {
  z-index: 2;
}

.player-shell video {
  position: relative;
  z-index: 2;
  object-fit: contain;
}
```

This change was verified on macOS but the owner reports that the real Android black screen still occurs.

## Important historical bug

The application previously rendered `<Watch />` outside the matching `<Routes>` tree. As a result, `useParams()` returned no slug and the page could remain on `Loading movie…` without requesting the movie API.

That bug was fixed in `src/App.tsx` by rendering `/watch/:slug` inside a dedicated `<Routes>` block. It is still important to confirm that the Android device is testing the current Docker image and not an older cached image/build.

## Current leading hypotheses

The root cause has not been proven. The following possibilities remain:

### 1. Android is testing an old/cached Docker build

The current Docker deployment is rebuilt with:

```bash
docker compose up -d --build --force-recreate
```

The Android browser may still have an old JavaScript bundle in its HTTP cache or service/browser cache. Test with a private tab or clear site data for the LAN origin.

### 2. The page/player initializes differently on a real Android user agent

The native stream succeeds, but the Vidstack provider may be initializing, hiding, or positioning the video differently after the React/player lifecycle on Android. Desktop and macOS emulation cannot prove this path.

### 3. Android autoplay/user-activation behavior

The app intentionally does not autoplay. Playback must begin from a real tap on Vidstack's Play button. A scripted `play()` call from developer tools can fail with `NotAllowedError`; that failure is expected and is not evidence of a media decode failure.

The Android test must use the visible Play button or the detail-page Play/Resume link.

### 4. Poster/control layering or player visibility

The poster initially covers the player and is expected to hide after playback starts. The current CSS raises the provider/video stacking order. If the real device remains black after a genuine tap, capture whether:

- the controls are visible;
- the Play button changes to Pause;
- the poster disappears;
- the video time advances;
- the native video element has a non-zero size;
- the browser reports a media error;
- network requests show range responses or failures.

### 5. LAN origin/network differences

The Android device should open the exact LAN origin, not `localhost`:

```text
http://10.0.80.125:9099/watch/<movie-slug>
```

`localhost` on Android means the Android device itself, not the Mac.

The direct stream URL and watch route must use the same host and port. If the page is opened from one origin while the stream URL resolves to another, CORS, cookie, or mixed-origin behavior may differ.

### 6. HTTP media behavior on the actual device/network

The direct link working makes this less likely, but capture the exact requests from the watch route. Compare:

- request URL;
- `Range` request header;
- status code (`200` or `206`);
- `Content-Range`;
- `Content-Length`;
- `Content-Type`;
- whether the request is cancelled immediately after player initialization.

## Required Android test evidence

On the real Android device, open the watch route, tap Play once, wait 5 seconds, then record:

1. Exact URL used, including host and port.
2. Android Chrome version and Android version.
3. Device model.
4. Whether the title bar and controls appear.
5. Whether the Play button changes to Pause.
6. Whether the time counter advances.
7. Whether the poster disappears.
8. Whether the direct stream URL still plays immediately afterward.
9. Any message in Chrome's remote DevTools console.
10. The stream request status and response headers from remote DevTools.

Useful browser probes in remote DevTools:

```js
const v = document.querySelector("video");
({
  src: v?.currentSrc,
  readyState: v?.readyState,
  networkState: v?.networkState,
  paused: v?.paused,
  currentTime: v?.currentTime,
  duration: v?.duration,
  error: v?.error && {
    code: v.error.code,
    message: v.error.message
  },
  rect: v && v.getBoundingClientRect().toJSON()
});
```

```js
({
  page: location.href,
  visibility: document.visibilityState,
  player: document.querySelector("[data-media-player]")?.getBoundingClientRect().toJSON(),
  provider: document.querySelector("[data-media-provider]")?.getBoundingClientRect().toJSON(),
  poster: document.querySelector(".vds-poster")?.getBoundingClientRect().toJSON(),
  posterVisible: document.querySelector(".vds-poster")?.hasAttribute("data-visible"),
  started: document.querySelector("[data-media-player]")?.hasAttribute("data-started")
});
```

## Decision about a separate mobile route

Do not create a mobile-only route yet.

A second route would duplicate the stream URL, resume logic, progress saving, error handling, presence heartbeat, and fullscreen behavior. The direct stream already working means the likely problem is player initialization, layout, browser cache, user activation, or the LAN origin—not the route path itself.

Prefer fixing the shared `/watch/:slug` route after obtaining real Android evidence. Create a separate mobile route only if remote Android diagnostics prove that Vidstack's desktop layout/provider path is incompatible with that device and a deliberately simpler native `<video controls playsInline>` route is required.

## Current deployment state

Docker container:

```text
amber-cinema: healthy
port: 9099
```

The image has been rebuilt with Vidstack and the current CSS stacking fix. The local library remains mounted through the existing named volumes.

## Next investigation

Use Chrome Remote Debugging from the Android device, capture the native video state after a real Play tap, and compare the watch-route stream request with the successful direct-stream request. Do not infer Android behavior from another MacBook browser test.
