import { useCallback, useEffect, useState } from "react";

import {
  expressionSpeechText,
  htmlToSpeechText,
  isSpeechSupported,
  speakText,
  stopSpeech,
} from "@/utils/speech";

export function useSpeech() {
  const [isSpeaking, setIsSpeaking] = useState(false);

  useEffect(() => () => stopSpeech(), []);

  const speak = useCallback(
    (html: string, lang?: string, expressionOnly = false) => {
      const text = expressionOnly
        ? expressionSpeechText(html)
        : htmlToSpeechText(html);
      if (!text) return;

      speakText(
        text,
        {
          onStart: () => setIsSpeaking(true),
          onEnd: () => setIsSpeaking(false),
          onError: () => setIsSpeaking(false),
        },
        lang,
      );
    },
    [],
  );

  const stop = useCallback(() => {
    stopSpeech();
    setIsSpeaking(false);
  }, []);

  const toggle = useCallback(
    (html: string, lang?: string, expressionOnly = false) => {
      if (isSpeaking) {
        stop();
        return;
      }
      speak(html, lang, expressionOnly);
    },
    [isSpeaking, speak, stop],
  );

  return {
    speak,
    stop,
    toggle,
    isSpeaking,
    isSupported: isSpeechSupported(),
  };
}
