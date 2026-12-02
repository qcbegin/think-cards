import DOMPurify from "dompurify";

type SpeakCallbacks = {
  onStart?: () => void;
  onEnd?: () => void;
  onError?: () => void;
};

let activeCallbacks: SpeakCallbacks | null = null;
// Held so Safari does not garbage-collect the utterance mid-speech, which
// silently drops its end event.
let activeUtterance: SpeechSynthesisUtterance | null = null;

function langBase(lang: string): string {
  return lang.toLowerCase().split("-")[0];
}

function voiceBaseName(name: string): string {
  return name.split("(")[0].trim();
}

// Apple's novelty voices. They are English-only, so the multi-language
// check below does not catch them, and they are useless to shadow.
const NOVELTY_VOICES = new Set([
  "albert", "bad news", "bahh", "bells", "boing", "bubbles", "cellos",
  "good news", "jester", "organ", "superstar", "trinoids", "whisper",
  "wobble", "zarvox",
]);

export function isNoveltyVoice(name: string): boolean {
  return NOVELTY_VOICES.has(voiceBaseName(name).toLowerCase());
}

// iOS mutes Web Speech while the ring/silent switch is on silent. A
// "playback" audio session plays through it, like video and music do
// (Safari 16.4+; other browsers do not have navigator.audioSession).
function requestPlaybackAudioSession(): void {
  const session = (navigator as Navigator & { audioSession?: { type: string } })
    .audioSession;
  if (!session || session.type === "playback") return;
  try {
    session.type = "playback";
  } catch {
    // Older WebKit may reject the assignment; speech still works unmuted.
  }
}

function pickVoice(lang: string | undefined): SpeechSynthesisVoice | undefined {
  if (!lang) return undefined;

  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return undefined;

  const base = langBase(lang);

  const matches = voices.filter(
    (v) =>
      v.localService && langBase(v.lang) === base && !isNoveltyVoice(v.name),
  );

  if (!matches.length) return undefined;

  const langsByName = new Map<string, Set<string>>();

  for (const v of voices) {
    const name = voiceBaseName(v.name);
    const set = langsByName.get(name) ?? new Set<string>();

    set.add(langBase(v.lang));
    langsByName.set(name, set);
  }

  const isCharacterVoice = (v: SpeechSynthesisVoice) =>
    (langsByName.get(voiceBaseName(v.name))?.size ?? 0) >= 3;

  const isPremium = (v: SpeechSynthesisVoice) =>
    /premium|enhanced/i.test(v.name);

  const score = (v: SpeechSynthesisVoice) =>
    (isPremium(v) ? 4 : 0) +
    (isCharacterVoice(v) ? 0 : 2) +
    (v.default ? 1 : 0);

  return [...matches].sort((a, b) => score(b) - score(a))[0];
}

export function htmlToSpeechText(html: string): string {
  return DOMPurify.sanitize(html, { ALLOWED_TAGS: [] }).trim();
}

// "produce" cards put the expression in <strong> and a usage note after it;
// read only the expression when there is one.
export function expressionSpeechText(html: string): string {
  const doc = new DOMParser().parseFromString(
    DOMPurify.sanitize(html),
    "text/html",
  );
  const strong = [...doc.querySelectorAll("strong, b")]
    .map((el) => el.textContent?.trim() ?? "")
    .filter(Boolean);

  return strong.length ? strong.join(". ") : htmlToSpeechText(html);
}

const HAN = /\p{Script=Han}/u;

// A voice for lang can read this text: Chinese characters only make sense
// to a Chinese or Japanese voice (e.g. skip the Chinese side of an English
// deck instead of reading it with an English voice).
export function canSpeakIn(text: string, lang: string): boolean {
  if (!text) return false;
  if (!HAN.test(text)) return true;
  return ["zh", "ja", "yue"].includes(langBase(lang));
}

export function isSpeechSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function speakText(
  text: string,
  callbacks?: SpeakCallbacks,
  lang?: string,
): boolean {
  if (!isSpeechSupported()) return false;

  const trimmed = text.trim();
  if (!trimmed) return false;

  stopSpeech();
  requestPlaybackAudioSession();

  const utterance = new SpeechSynthesisUtterance(trimmed);
  if (lang) utterance.lang = lang;

  const voice = pickVoice(lang);

  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang;
  }

  const callbacksRef = callbacks ?? null;
  activeCallbacks = callbacksRef;

  utterance.onstart = () => {
    if (activeCallbacks === callbacksRef) callbacksRef?.onStart?.();
  };

  utterance.onend = () => {
    if (activeCallbacks !== callbacksRef) return;
    activeCallbacks = null;
    callbacksRef?.onEnd?.();
  };

  utterance.onerror = () => {
    if (activeCallbacks !== callbacksRef) return;
    activeCallbacks = null;
    callbacksRef?.onError?.();
  };

  // Speak in the same tick as the tap: iOS Safari only allows speech that
  // starts directly from a user gesture, and drops deferred calls silently.
  activeUtterance = utterance;
  window.speechSynthesis.speak(utterance);
  if (window.speechSynthesis.paused) window.speechSynthesis.resume();

  return true;
}

export function stopSpeech(): void {
  if (!isSpeechSupported()) return;

  const callbacks = activeCallbacks;
  activeCallbacks = null;
  if (activeUtterance) activeUtterance.onend = null;
  activeUtterance = null;

  const synth = window.speechSynthesis;
  if (synth.speaking || synth.pending) synth.cancel();
  callbacks?.onEnd?.();
}
