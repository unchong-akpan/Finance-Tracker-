import { useCallback, useEffect, useRef, useState } from 'react';

const SpeechRecognitionApi =
  typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

/**
 * Speech in (Web Speech API recognition) and speech out (speechSynthesis).
 *
 * - startListening({ onFinal, onEnd, onError }) listens for a single utterance
 *   and hands the final transcript back; interim text lands in the `interim`
 *   state so the caller can show a live preview.
 * - speak(text, { onEnd }) reads a reply aloud.
 */
export function useSpeech({ lang = 'en-US' } = {}) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const recognitionRef = useRef(null);
  const handlersRef = useRef({});

  const recognitionSupported = Boolean(SpeechRecognitionApi);
  const speechSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  const stopListening = useCallback(() => {
    handlersRef.current = {};
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // already stopped
      }
    }
    recognitionRef.current = null;
    setListening(false);
    setInterim('');
  }, []);

  const stopSpeaking = useCallback(() => {
    if (!speechSupported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
    setSpeaking(false);
  }, [speechSupported]);

  const startListening = useCallback(
    ({ onFinal, onEnd, onError } = {}) => {
      if (!SpeechRecognitionApi) return false;

      stopSpeaking();
      stopListening();

      const rec = new SpeechRecognitionApi();
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      handlersRef.current = { onFinal, onEnd, onError };

      rec.onresult = (event) => {
        let interimText = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          if (result.isFinal) finalText += result[0].transcript;
          else interimText += result[0].transcript;
        }
        setInterim(interimText);
        if (finalText.trim()) {
          setInterim('');
          handlersRef.current.onFinal?.(finalText.trim());
        }
      };

      rec.onerror = (event) => {
        setListening(false);
        setInterim('');
        const { onError: handleError } = handlersRef.current;
        handlersRef.current = {};
        handleError?.(event.error);
      };

      rec.onend = () => {
        setListening(false);
        setInterim('');
        const { onEnd: handleEnd } = handlersRef.current;
        handlersRef.current = {};
        handleEnd?.();
      };

      try {
        rec.start();
        recognitionRef.current = rec;
        setListening(true);
        return true;
      } catch {
        setListening(false);
        handlersRef.current = {};
        return false;
      }
    },
    [lang, stopListening, stopSpeaking]
  );

  const speak = useCallback(
    (text, { rate = 1, pitch = 1, onEnd } = {}) => {
      if (!speechSupported || !text) {
        onEnd?.();
        return false;
      }
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang;
        utterance.rate = rate;
        utterance.pitch = pitch;

        const voices = window.speechSynthesis.getVoices();
        const preferred =
          voices.find((v) => v.lang?.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase())) ||
          voices.find((v) => v.lang?.toLowerCase().startsWith('en'));
        if (preferred) utterance.voice = preferred;

        utterance.onstart = () => setSpeaking(true);
        utterance.onend = () => {
          setSpeaking(false);
          onEnd?.();
        };
        utterance.onerror = () => {
          setSpeaking(false);
          onEnd?.();
        };

        window.speechSynthesis.speak(utterance);
        return true;
      } catch {
        setSpeaking(false);
        onEnd?.();
        return false;
      }
    },
    [lang, speechSupported]
  );

  // Warm the voice list (Chrome loads it asynchronously) and clean up on unmount.
  useEffect(() => {
    if (!speechSupported) return undefined;
    const synth = window.speechSynthesis;
    const load = () => synth.getVoices();
    load();
    synth.addEventListener?.('voiceschanged', load);
    return () => {
      synth.removeEventListener?.('voiceschanged', load);
      synth.cancel();
    };
  }, [speechSupported]);

  useEffect(() => {
    return () => {
      handlersRef.current = {};
    };
  }, []);

  return {
    recognitionSupported,
    speechSupported,
    listening,
    interim,
    speaking,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
  };
}
