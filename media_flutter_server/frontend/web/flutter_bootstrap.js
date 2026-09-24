{{flutter_js}}
{{flutter_build_config}}

_flutter.loader.load({
  // The Flutter service worker is deliberately NOT enabled.
  //
  // It caches `main.dart.js` aggressively, and because this app lives at a fixed
  // LAN address that never changes, a cached build is served indefinitely: a new
  // `flutter build web` produces different content at the same URL, the service
  // worker keeps returning the old copy, and an update appears simply not to have
  // happened. That is not hypothetical — it is what happened during development
  // here, and the symptom was an app that booted to an empty glass pane with no
  // error anywhere.
  //
  // This template pins the version to null, which is the loader's documented way
  // to skip registration entirely. For a LAN app the offline cache buys almost
  // nothing, so correct updates are worth far more than offline support.
  serviceWorkerSettings: null,
  onEntrypointLoaded: async function (engineInitializer) {
    const appRunner = await engineInitializer.initializeEngine();
    await appRunner.runApp();
  },
});
