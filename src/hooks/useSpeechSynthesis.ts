// src/hooks/useSpeechSynthesis.ts
"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface SpeakOptions {
  rate?: number;
  pitch?: number;
  volume?: number;
  lang?: string;
  onEnd?: () => void;
}

export function useSpeechSynthesis() {
  const [supported, setSupported] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const queueRef = useRef<string[]>([]);
  const speakingRef = useRef(false);
  const preferredVoiceRef = useRef<SpeechSynthesisVoice | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setSupported(false);
      return;
    }
    setSupported(true);

    const loadVoices = () => {
      const v = window.speechSynthesis.getVoices();
      setVoices(v);
      const en = v.find((x) => x.lang.startsWith("en")) ?? v[0] ?? null;
      preferredVoiceRef.current = en;
    };

    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
      window.speechSynthesis.cancel();
    };
  }, []);

  const speakNow = useCallback(
    (text: string, options: SpeakOptions = {}) => {
      if (!supported || !text.trim()) return;
      const clean = text
        .replace(/[*#_`~]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!clean) return;

      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.rate = options.rate ?? 1.0;
      utterance.pitch = options.pitch ?? 1.0;
      utterance.volume = options.volume ?? 1.0;
      utterance.lang = options.lang ?? "en-US";
      if (preferredVoiceRef.current) utterance.voice = preferredVoiceRef.current;

      utterance.onstart = () => setSpeaking(true);
      utterance.onend = () => {
        setSpeaking(false);
        speakingRef.current = false;
        options.onEnd?.();
        const next = queueRef.current.shift();
        if (next) {
          speakingRef.current = true;
          speakNow(next, options);
        }
      };
      utterance.onerror = () => {
        setSpeaking(false);
        speakingRef.current = false;
      };

      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    },
    [supported],
  );

  const speak = useCallback(
    (text: string, options: SpeakOptions = {}) => {
      if (!supported || !text.trim()) return;
      if (speakingRef.current) {
        if (queueRef.current.length < 3) {
          queueRef.current.push(text);
        }
        return;
      }
      speakingRef.current = true;
      speakNow(text, options);
    },
    [supported, speakNow],
  );

  const stop = useCallback(() => {
    if (typeof window === "undefined") return;
    queueRef.current = [];
    speakingRef.current = false;
    window.speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  return { supported, speaking, voices, speak, stop };
}