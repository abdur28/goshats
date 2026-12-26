import { useSyncExternalStore } from "react";
import { AppState, PermissionsAndroid, Platform } from "react-native";
import { AudioDeviceModule, registerGlobals } from "@livekit/react-native";
import { LogLevel, Room, RoomEvent, setLogLevel } from "livekit-client";
import * as Telecom from "expo-callkit-telecom";
import {
  endCall as endCallOnServer,
  joinCall,
  listenToCallStatus,
  registerCallDevice,
  addBeforeSignOut,
  startCall,
  type CallConnection,
} from "@goshats/firebase";

/**
 * One call at a time, tied together from three places:
 *   the phone's own call system (ringing, lock screen, audio routing),
 *   LiveKit (the voices),
 *   our backend (who may call whom, and whether the call is still up).
 */

const quietly = (work: Promise<unknown>) =>
  work.catch((error) => console.warn("[calls]", error?.message ?? error));

// iOS's call system owns the audio during a call, so LiveKit must not set it up.
registerGlobals({ autoConfigureAudioSession: false });
setLogLevel(LogLevel.warn);

if (Platform.OS === "ios") {
  // iOS switches the audio on a moment after a call is answered. A microphone
  // opened before that stays silent for the whole call, so LiveKit is held back
  // until then. It starts anything already waiting by itself.
  const allowAudio = (allowed: boolean) =>
    quietly(
      AudioDeviceModule.setEngineAvailability({
        isInputAvailable: allowed,
        isOutputAvailable: allowed,
      })
    );
  allowAudio(false);
  Telecom.addAudioSessionActivatedListener(() => void allowAudio(true));
  Telecom.addAudioSessionDeactivatedListener(() => void allowAudio(false));
}

/** The server stops accepting an answer shortly after this. */
const NO_ANSWER_MS = 45 * 1000;

export interface CallState {
  phase: "idle" | "calling" | "connecting" | "connected" | "reconnecting";
  name: string;
  muted: boolean;
  speaker: boolean;
  connectedAt: number | null;
  /** Shown as a small bar, so the map stays usable during a call. */
  minimised: boolean;
}

interface ActiveCall {
  /** The id the phone's call system uses. Null until the phone accepts it. */
  nativeId: string | null;
  callId: string | null;
  room: Room | null;
  onUnanswered?: () => void;
  cleanup: (() => void)[];
}

const IDLE: CallState = {
  phase: "idle",
  name: "",
  muted: false,
  speaker: false,
  connectedAt: null,
  minimised: false,
};

let state = IDLE;
let active: ActiveCall | null = null;
const subscribers = new Set<() => void>();

function update(patch: Partial<CallState>) {
  state = { ...state, ...patch };
  subscribers.forEach((notify) => notify());
}

export function useCallState(): CallState {
  return useSyncExternalStore(
    (notify) => {
      subscribers.add(notify);
      return () => subscribers.delete(notify);
    },
    () => state
  );
}

/** iOS asks by itself the first time the microphone is opened. */
async function allowMicrophone(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  const result = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
  );
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

/** Clears our side of a call. Safe to repeat. */
function release(call: ActiveCall) {
  call.cleanup.splice(0).forEach((undo) => undo());
  if (call.room) quietly(call.room.disconnect());
  call.room = null;
  if (active === call) {
    active = null;
    update(IDLE);
  }
}

/** Ends a call that did not end through the phone's own call screen. */
function finish(call: ActiveCall, reason: Telecom.CallEndedReason, unanswered = false) {
  if (active !== call) return;
  const { nativeId, callId, onUnanswered } = call;
  release(call);
  if (nativeId) quietly(Telecom.reportCallEnded(nativeId, reason));
  if (callId) quietly(endCallOnServer(callId, unanswered));
  if (unanswered) onUnanswered?.();
}

/** Joins the audio and keeps following the call until it is over. */
async function connect(
  call: ActiveCall,
  connection: CallConnection,
  onOtherPersonHere: () => void
) {
  const room = new Room();
  call.room = room;

  room
    .on(RoomEvent.ParticipantConnected, onOtherPersonHere)
    .on(RoomEvent.ParticipantDisconnected, () => finish(call, "remoteEnded"))
    .on(RoomEvent.Reconnecting, () => {
      if (state.phase === "connected") update({ phase: "reconnecting" });
    })
    .on(RoomEvent.Reconnected, () => {
      if (state.phase === "reconnecting") update({ phase: "connected" });
    })
    .on(RoomEvent.Disconnected, () => finish(call, "failed"));

  call.cleanup.push(
    () => room.removeAllListeners(),
    listenToCallStatus(connection.callId, (status) => {
      if (status === "ringing" || status === "accepted" || active !== call) return;
      finish(call, "remoteEnded");
      if (status === "declined" || status === "missed") call.onUnanswered?.();
    })
  );

  await room.connect(connection.url, connection.token);
  await room.localParticipant.setMicrophoneEnabled(!state.muted);
  if (room.remoteParticipants.size > 0) onOtherPersonHere();
}

function markConnected() {
  if (state.connectedAt === null) {
    update({ phase: "connected", connectedAt: Date.now() });
  }
}

/** Returns a message to show when the call could not be placed. */
export async function placeCall(input: {
  orderId: string;
  name: string;
  onUnanswered: () => void;
}): Promise<string | null> {
  if (active) return "You are already on a call.";
  const call: ActiveCall = {
    nativeId: null,
    callId: null,
    room: null,
    onUnanswered: input.onUnanswered,
    cleanup: [],
  };
  active = call;

  if (!(await allowMicrophone())) {
    release(call);
    return "Allow the microphone in your phone's settings to make in-app calls.";
  }
  update({ ...IDLE, phase: "calling", name: input.name });

  try {
    const connection = await startCall(input.orderId);
    call.callId = connection.callId;
    // Hung up while the request was on its way.
    if (active !== call) {
      quietly(endCallOnServer(connection.callId));
      return null;
    }

    const nativeId = await Telecom.startOutgoingCall(
      { id: connection.calleeId, displayName: input.name },
      { hasVideo: false, supportsHolding: false, supportsDTMF: false }
    );
    if (active !== call) {
      quietly(Telecom.endCall(nativeId));
      return null;
    }
    call.nativeId = nativeId;

    const timer = setTimeout(() => finish(call, "unanswered", true), NO_ANSWER_MS);
    call.cleanup.push(() => clearTimeout(timer));

    await connect(call, connection, () => {
      clearTimeout(timer);
      markConnected();
      quietly(Telecom.reportOutgoingCallConnected(nativeId));
    });
    return null;
  } catch (error: any) {
    if (active !== call) return null;
    finish(call, "failed");
    // Callable errors carry text written for users; anything else does not.
    return String(error?.code ?? "").startsWith("functions/") &&
      error.code !== "functions/internal"
      ? error.message
      : "Check your internet connection and try again.";
  }
}

async function answer({ id, requestId }: Telecom.CallAnsweredEvent) {
  const session = await Telecom.getActiveCallSession();
  const incoming = session?.id === id ? session.incomingCallEvent : undefined;
  if (!incoming || active) {
    await Telecom.failIncomingCallConnected(id, requestId);
    return;
  }

  const call: ActiveCall = {
    nativeId: id,
    callId: incoming.serverCallId,
    room: null,
    cleanup: [],
  };
  active = call;
  update({ ...IDLE, phase: "connecting", name: incoming.caller.displayName ?? "GoShats" });

  try {
    // Answer first: the server only waits so long, and a permission question
    // can sit on the screen.
    const connection = await joinCall(incoming.serverCallId);
    if (!(await allowMicrophone())) throw new Error("Microphone not allowed");
    if (active !== call) return;
    await connect(call, connection, markConnected);
    if (active !== call) return;
    await Telecom.fulfillIncomingCallConnected(requestId);
  } catch (error: any) {
    console.warn("[calls] could not answer:", error?.message);
    if (active !== call) return;
    release(call);
    quietly(Telecom.failIncomingCallConnected(id, requestId));
    quietly(endCallOnServer(incoming.serverCallId));
  }
}

/**
 * Stops an iPhone ringing when the caller gives up. Android gets a push for
 * this, but on iOS every call push has to show a new call.
 */
async function stopRingingWhenOver(id: string): Promise<() => void> {
  const session = await Telecom.getActiveCallSession();
  const callId = session?.id === id ? session.incomingCallEvent?.serverCallId : undefined;
  if (!callId) return () => {};
  const stop = listenToCallStatus(callId, (status) => {
    if (status === "ringing") return;
    stop();
    // Once answered, the call itself follows the status.
    if (status !== "accepted" && active?.nativeId !== id) {
      quietly(Telecom.reportCallEnded(id, "remoteEnded"));
    }
  });
  return stop;
}

export function hangUp() {
  const call = active;
  if (!call) return;
  if (call.nativeId) quietly(Telecom.endCall(call.nativeId));
  // Don't wait for the phone to confirm before going quiet.
  release(call);
  if (call.callId) quietly(endCallOnServer(call.callId));
}

export function toggleMute() {
  if (active?.nativeId) quietly(Telecom.setMuted(active.nativeId, !state.muted));
}

export function toggleSpeaker() {
  Telecom.setAudioSessionPortOverride(!state.speaker);
  update({ speaker: !state.speaker });
}

export function setMinimised(minimised: boolean) {
  update({ minimised });
}

/** Call once an account is signed in. Returns a function that undoes it. */
export function startListeningForCalls(): () => void {
  let registered: string | null = null;
  const saveToken = () => {
    const device = Telecom.getVoIPPushToken();
    if (!device || device.token === registered) return;
    registered = device.token;
    quietly(
      registerCallDevice(device).catch((error) => {
        registered = null;
        throw error;
      })
    );
  };

  let stopWatching = () => {};
  const subscriptions = [
    // Tries again if saving failed earlier, e.g. the app opened with no network.
    AppState.addEventListener("change", (status) => {
      if (status === "active") saveToken();
    }),
    Telecom.addVoIPPushTokenUpdatedListener(saveToken),
    ...(Platform.OS === "ios"
      ? [
          Telecom.addIncomingCallReportedListener(({ id }) => {
            stopWatching();
            quietly(stopRingingWhenOver(id).then((stop) => (stopWatching = stop)));
          }),
        ]
      : []),
    Telecom.addCallAnsweredListener((event) => void quietly(answer(event))),
    // Ended from the phone's call screen, or an incoming call declined there.
    Telecom.addCallEndedListener(({ id, session }) => {
      const callId = session?.incomingCallEvent?.serverCallId;
      if (active?.nativeId === id) {
        const call = active;
        release(call);
        if (call.callId) quietly(endCallOnServer(call.callId));
      } else if (callId) {
        quietly(endCallOnServer(callId));
      }
    }),
    // The phone gave up by itself, or the other side ended it.
    Telecom.addReportedCallEndedListener(({ id, session, reason }) => {
      const callId = session?.incomingCallEvent?.serverCallId;
      if (active?.nativeId === id) finish(active, reason, reason === "unanswered");
      else if (callId && reason === "unanswered") quietly(endCallOnServer(callId, true));
    }),
    Telecom.addSetMutedActionListener(({ id, isMuted }) => {
      if (active?.nativeId !== id) return;
      update({ muted: isMuted });
      if (active.room) quietly(active.room.localParticipant.setMicrophoneEnabled(!isMuted));
    }),
  ];

  Telecom.registerVoIPPush();
  saveToken();
  const forgetSignOutTask = addBeforeSignOut(async () => {
    hangUp();
    const token = registered;
    registered = null;
    if (token) await registerCallDevice({ token, remove: true });
  });

  return () => {
    subscriptions.forEach((subscription) => subscription.remove());
    stopWatching();
    forgetSignOutTask();
  };
}
