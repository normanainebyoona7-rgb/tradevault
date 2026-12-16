// src/hooks/useSpeechSynthesis.ts
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface SpeakOptions {
  rate?: number;
  pitch?: number;
  volume?: number;
  lang?: string;
  voiceName?: string;
  onEnd?: () => void;
}

export type VoiceGender = "male" | "female";

const FEMALE_HINTS = ["female", "woman", "samantha", "zira", "aria", "jenny", "susan", "karen", "victoria", "moira", "tessa", "fiona"];
const MALE_HINTS = ["male", "man", "david", "daniel", "alex", "mark", "george", "james", "ryan", "tom", "oliver"];

function pickGenderVoice(
  voices: SpeechSynthesisVoice[],
  gender: VoiceGender,
  lang = "en",
): SpeechSynthesisVoice | null {
  const english = voices.filter((v) => v.lang.toLowerCase().startsWith(lang));
  const pool = english.length > 0 ? english : voices;
  if (pool.length === 0) return null;

  const hints = gender === "female" ? FEMALE_HINTS : MALE_HINTS;
  for (const hint of hints) {
    const match = pool.find((v) => v.name.toLowerCase().includes(hint));
    if (match) return match;
  }
  // If only one English voice exists, return it
  return pool.find((v) => v.lang.toLowerCase().startsWith("en")) ?? pool[0] ?? null;
}

export function useSpeechSynthesis(initialGender: VoiceGender = "female") {
  const [supported, setSupported] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [gender, setGender] = useState<VoiceGender>(initialGender);
  const genderRef = useRef<VoiceGender>(initialGender);
  const queueRef = useRef<string[]>([]);
  const speakingRef = useRef(false);
  const preferredVoiceRef = useRef<SpeechSynthesisVoice | null>(null);
  const optionsRef = useRef<SpeakOptions>({});

  useEffect(() => {
    genderRef.current = gender;
    const v = window.speechSynthesis?.getVoices?.() ?? [];
    preferredVoiceRef.current = pickGenderVoice(v, gender);
  }, [gender]);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setSupported(false);
      return;
    }
    setSupported(true);

    const loadVoices = () => {
      const v = window.speechSynthesis.getVoices();
      setVoices(v);
      preferredVoiceRef.current = pickGenderVoice(v, genderRef.current);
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
      const clean = text.replace(/[*#_`~]/g, "").replace(/\s+/g, " ").trim();
      if (!clean) return;

      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.rate = options.rate ?? 1.05;
      utterance.pitch = options.pitch ?? (genderRef.current === "female" ? 1.05 : 0.95);
      utterance.volume = options.volume ?? 1.0;
      utterance.lang = options.lang ?? preferredVoiceRef.current?.lang ?? "en-US";

      const voice =
        options.voiceName
          ? voices.find((v) => v.name === options.voiceName) ?? preferredVoiceRef.current
          : preferredVoiceRef.current;
      if (voice) utterance.voice = voice;

      utterance.onstart = () => setSpeaking(true);
      utterance.onend = () => {
        setSpeaking(false);
        speakingRef.current = false;
        options.onEnd?.();
        const next = queueRef.current.shift();
        if (next) {
          speakingRef.current = true;
          speakNow(next, optionsRef.current);
        }
      };
      utterance.onerror = () => {
        setSpeaking(false);
        speakingRef.current = false;
      };

      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    },
    [supported, voices],
  );

  const speak = useCallback(
    (text: string, options: SpeakOptions = {}) => {
      if (!supported || !text.trim()) return;
      optionsRef.current = options;
      if (speakingRef.current) {
        if (queueRef.current.length < 4) {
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

  const availableVoices = useMemo(
    () => voices.filter((v) => v.lang.toLowerCase().startsWith("en")),
    [voices],
  );

  return {
    supported,
    speaking,
    voices: availableVoices,
    allVoices: voices,
    gender,
    setGender,
    speak,
    stop,
  };
}