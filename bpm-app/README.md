# Vinyl BPM phone app

Wraps the website's `bpm.html` as a phone app using
[Capacitor](https://capacitorjs.com). There is one copy of the code: edit
`bpm.html`, `css/bpm.css` and `js/bpm*.js` in the site, not anything in `www/`,
which is generated.

## Android

`.github/workflows/vinyl-bpm-android.yml` builds the app whenever those files
change, tries it on an emulated phone, and puts `VinylBPM.apk` on the
"Vinyl BPM Android app" release.

To build on your own computer (needs Android Studio and Node 22):

    npm ci && npm run sync && npx cap open android

### Signing

Android only installs an update over an existing app if both were signed with
the same key. Until a key is configured, each build is signed with a throwaway
one, so the old app must be uninstalled first, which deletes its saved list.
Use "Share list" before and "Load a saved list" after.

For updates that install normally, add these repository secrets:
`VINYLBPM_KEYSTORE_B64`, `VINYLBPM_KEYSTORE_PASSWORD`, `VINYLBPM_KEY_ALIAS`,
`VINYLBPM_KEY_PASSWORD`. Never commit the keystore: this repository is public.

## iPhone, later

Needs a Mac with Xcode and an Apple developer account:

    npm i @capacitor/ios@8 && npx cap add ios && npm run sync

Then add `NSMicrophoneUsageDescription` to `ios/App/App/Info.plist` and test
the microphone on a real iPhone.
