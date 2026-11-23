import * as THREE from "three";
import type {
  AutumnAudioKey,
  AutumnTemplateRepository,
} from "./AutumnTemplateRepository";

export type AutumnSceneName = "main" | "left" | "right";
export type AutumnEffectName =
  | "walk"
  | "recording"
  | "rainbow"
  | "bell"
  | "leaves"
  | "peoples"
  | "whale";

interface SceneAudioConfig {
  background: AutumnAudioKey;
  effects: Partial<Record<AutumnEffectName, AutumnAudioKey>>;
  effectVolume: number;
}

const SCENE_AUDIO: Record<AutumnSceneName, SceneAudioConfig> = {
  main: {
    background: "mainBackgroundAudio",
    effects: {
      walk: "mainWalkAudio",
      recording: "mainRecordingAudio",
    },
    effectVolume: 0.7,
  },
  left: {
    background: "leftBackgroundAudio",
    effects: {
      peoples: "leftPeopleAudio",
      bell: "leftBellAudio",
      whale: "leftWhaleAudio",
    },
    effectVolume: 1,
  },
  right: {
    background: "rightBackgroundAudio",
    effects: {
      rainbow: "rightRainbowAudio",
      bell: "rightBellAudio",
      leaves: "rightLeavesAudio",
    },
    effectVolume: 1,
  },
};

function pause(audio: THREE.Audio | null | undefined): void {
  if (!audio?.isPlaying) return;
  try {
    audio.pause();
  } catch {
    // Three may already have released the active source node.
  }
}

function reset(audio: THREE.Audio | null | undefined): void {
  if (!audio) return;
  try {
    audio.stop();
  } catch {
    // 尚未创建 source 或已经结束时无需额外处理。
  }
}

function readMutedPreference(): boolean {
  try {
    return localStorage.getItem("banner_audio_paused") === "1";
  } catch {
    return false;
  }
}

function persistMutedPreference(muted: boolean): void {
  try {
    localStorage.setItem("banner_audio_paused", muted ? "1" : "0");
  } catch {
    // 存储不可用不应阻断真实音频状态切换。
  }
}

function stop(audio: THREE.Audio): void {
  try {
    if (audio.isPlaying) audio.stop();
  } catch {
    // Best-effort during idempotent teardown.
  }
  try {
    audio.disconnect();
  } catch {
    // It may already be disconnected by Three.
  }
  try {
    audio.getOutput().disconnect();
  } catch {
    // The gain may already be detached from the borrowed listener.
  }
}

export class AutumnAudioManager {
  private readonly audios = new Map<AutumnAudioKey, THREE.Audio>();
  private readonly activeEffects = new Map<AutumnEffectName, THREE.Audio>();
  private currentBackground: THREE.Audio | null = null;
  private muted = readMutedPreference();
  private disposed = false;

  constructor(
    private readonly listener: THREE.AudioListener,
    private readonly templates: AutumnTemplateRepository,
  ) {}

  public activateScene(sceneName: AutumnSceneName): void {
    if (this.disposed) return;
    pause(this.currentBackground);
    for (const [name, audio] of this.activeEffects) {
      if (name === "recording") continue;
      if (audio.loop) {
        pause(audio);
      } else {
        reset(audio);
      }
    }
    this.activeEffects.clear();

    const config = SCENE_AUDIO[sceneName];
    const background = this.audio(config.background);
    background.setLoop(true);
    background.setVolume(0.3);
    this.currentBackground = background;

    for (const [name, key] of Object.entries(config.effects)) {
      if (!key) continue;
      const audio = this.audio(key);
      audio.setLoop(name === "walk");
      audio.setVolume(config.effectVolume);
      this.activeEffects.set(name as AutumnEffectName, audio);
    }

    if (!this.muted) this.play(background);
  }

  public playEffect(name: AutumnEffectName): void {
    if (this.disposed || this.muted) return;
    const audio = this.activeEffects.get(name);
    if (!audio) return;
    if (audio.isPlaying && !audio.loop) {
      try {
        audio.stop();
      } catch {
        // Replaying a one-shot is best-effort.
      }
    }
    this.play(audio);
  }

  public stopEffect(name: AutumnEffectName): void {
    pause(this.activeEffects.get(name));
  }

  public async setMuted(muted: boolean): Promise<boolean> {
    if (this.disposed || this.muted === muted) return this.muted;
    if (!muted) {
      try {
        await this.listener.context.resume();
      } catch {
        return this.muted;
      }
      if (this.disposed) return this.muted;
    }
    this.muted = muted;
    persistMutedPreference(muted);
    if (muted) {
      pause(this.currentBackground);
      for (const audio of this.activeEffects.values()) pause(audio);
    } else if (this.currentBackground) {
      this.play(this.currentBackground);
    }
    return this.muted;
  }

  public get isMuted(): boolean {
    return this.muted;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const audio of this.audios.values()) stop(audio);
    this.audios.clear();
    this.activeEffects.clear();
    this.currentBackground = null;
  }

  private audio(key: AutumnAudioKey): THREE.Audio {
    const existing = this.audios.get(key);
    if (existing) return existing;
    const audio = new THREE.Audio(this.listener);
    audio.setBuffer(this.templates.audio(key));
    this.audios.set(key, audio);
    return audio;
  }

  private play(audio: THREE.Audio): void {
    if (audio.isPlaying) return;
    try {
      audio.play();
    } catch {
      // A suspended AudioContext is resumed by the next user gesture.
    }
  }
}
