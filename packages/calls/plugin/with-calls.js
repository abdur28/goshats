const { withDangerousMod, withInfoPlist, withPlugins } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

/** Copies CallEndedReceiver.kt into the generated Android project. */
function withCallEndedReceiver(config) {
  return withDangerousMod(config, [
    "android",
    (config) => {
      const packageName = config.android?.package;
      if (!packageName) throw new Error("with-calls: android.package is not set");
      const dir = path.join(
        config.modRequest.platformProjectRoot,
        "app/src/main/java",
        ...packageName.split(".")
      );
      fs.mkdirSync(dir, { recursive: true });
      const source = fs
        .readFileSync(path.join(__dirname, "CallEndedReceiver.kt"), "utf8")
        .replace(/^package .*$/m, `package ${packageName}`);
      fs.writeFileSync(path.join(dir, "CallEndedReceiver.kt"), source);
      return config;
    },
  ]);
}

/** Where an iPhone reports a declined call; see patches/expo-callkit-telecom. */
function withDeclineUrl(config) {
  return withInfoPlist(config, (config) => {
    config.modResults.GoShatsDeclineUrl =
      "https://us-central1-goshats.cloudfunctions.net/declineCall";
    return config;
  });
}

/** Everything in-app calls need in the native projects, for both apps. */
module.exports = function withCalls(config, { microphonePermission, notificationIcon }) {
  return withPlugins(config, [
    // The calling library needs Android 8 and iOS 16.
    ["expo-build-properties", { android: { minSdkVersion: 26 } }],
    ["@livekit/react-native-expo-plugin", { android: { audioType: "communication" } }],
    ["@config-plugins/react-native-webrtc", { cameraPermission: false, microphonePermission }],
    [
      "expo-callkit-telecom",
      {
        microphonePermission,
        cameraPermission: false,
        supportsVideo: false,
        includesCallsInRecents: false,
        incomingCallTimeout: 45,
        outgoingCallTimeout: 60,
        notificationIconAndroid: notificationIcon,
        sounds: ["../../packages/calls/assets/ringback.wav"],
        defaultDialtone: "ringback.wav",
        androidEventReceiver: ".CallEndedReceiver",
      },
    ],
    withCallEndedReceiver,
    withDeclineUrl,
  ]);
};
