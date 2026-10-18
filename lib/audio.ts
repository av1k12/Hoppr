import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';

type Cue = 'success' | 'alert' | 'complete';

const SOURCES: Record<Cue, number> = {
  success: require('../assets/sounds/success.wav'),
  alert: require('../assets/sounds/alert.wav'),
  complete: require('../assets/sounds/complete.wav'),
};

const players: Partial<Record<Cue, AudioPlayer>> = {};
let modeReady = false;

async function ensureAudioMode() {
  if (modeReady) return;

  await setAudioModeAsync({
    playsInSilentMode: true,
    allowsRecording: false,
    shouldPlayInBackground: false,
    shouldRouteThroughEarpiece: false,
    interruptionMode: 'duckOthers',
  });
  modeReady = true;
}

function playerFor(cue: Cue) {
  const existing = players[cue];
  if (existing) return existing;

  const player = createAudioPlayer(SOURCES[cue]);
  player.volume = 0.68;
  player.loop = false;
  players[cue] = player;
  return player;
}

async function playCue(cue: Cue) {
  try {
    await ensureAudioMode();
    const player = playerFor(cue);
    await player.seekTo(0);
    player.play();
  } catch {
    // Audio must never crash the app if a cue fails to load or play.
  }
}

export async function playSuccessSound() {
  await playCue('success');
}

export async function playAlertSound() {
  await playCue('alert');
}

export async function playCompleteSound() {
  await playCue('complete');
}
