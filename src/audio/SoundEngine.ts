/**
 * Web Audio API による 100% プロシージャル・ホラー音響エンジン。
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;
  private masterVolume = 0.85;
  private windGain: GainNode | null = null;
  private chaseGain: GainNode | null = null;
  private chaseStepTimer = 0;
  private chaseNoteIndex = 0;
  private heartbeatTimer = 0;
  private enemyStepTimer = 0;
  private trainAudioCooldown = 0;
  private pantTimer = 0;

  private get out(): AudioNode {
    return this.masterGain ?? this.ctx!.destination;
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.05);
    }
  }

  public init(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.masterVolume;
    this.masterGain.connect(this.ctx.destination);

    // 2秒間のホワイトノイズバッファ
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, sr * 2, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;

    // 真冬の夜風・吹雪アンビエント
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = buf;
    windSrc.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 340;
    filter.Q.value = 1.6;

    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.14;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.055;
    windSrc.connect(filter);
    filter.connect(this.windGain);
    this.windGain.connect(this.out);
    windSrc.start();

    this.chaseGain = this.ctx.createGain();
    this.chaseGain.gain.value = 0;
    this.chaseGain.connect(this.out);
  }

  public setWindIntensity(level: number): void {
    if (!this.windGain || !this.ctx) return;
    this.windGain.gain.setTargetAtTime(0.04 + level * 0.05, this.ctx.currentTime, 0.3);
  }

  public playSnowFootstep(isSprinting: boolean, isCrouching: boolean): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = isSprinting ? 1850 : isCrouching ? 950 : 1400;
    filter.Q.value = 2.2;

    const gain = this.ctx.createGain();
    const peak = isSprinting ? 0.15 : isCrouching ? 0.045 : 0.095;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.out);
    src.start(now, Math.random() * 1.5, 0.12);
  }

  public playFlashlightClick(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1400, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.035);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  public playHideToggle(): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 500;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.08, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.out);
    src.start(now, 0, 0.2);
  }

  /**
   * 懐中電灯ストロボ閃光の炸裂音。
   */
  public playFlashStrobe(): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2600, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.22);
    const og = this.ctx.createGain();
    og.gain.setValueAtTime(0.18, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(og);
    og.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.26);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1800;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.14, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    src.connect(hp);
    hp.connect(ng);
    ng.connect(this.out);
    src.start(now, 0, 0.14);
  }

  /**
   * 鬼が閃光でひるんだ時の呻き音。
   */
  public playChaserStunned(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [146.83, 155.56].forEach((f) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.55, now + 0.55);
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 540;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.12, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
      osc.connect(lp);
      lp.connect(g);
      g.connect(this.out);
      osc.start(now);
      osc.stop(now + 0.6);
    });
  }

  /**
   * 追跡者の視線を切った時の微かな安心キュー。
   */
  public playSightBreakCue(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.exponentialRampToValueAtTime(293.66, now + 0.24);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  /**
   * 青鬼遭遇瞬間の不協和音スティンガー。
   */
  public playEncounterStinger(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const freqs = [233.08, 246.94, 493.88, 740.0];
    freqs.forEach((f) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, now);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.075, now);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.75);
      osc.connect(g);
      g.connect(this.out);
      osc.start(now);
      osc.stop(now + 0.8);
    });
  }

  /**
   * 深夜の音響式歩行者信号「カッコー…カッコー…」（3D定位）。
   */
  public playPedestrianCuckoo(volume: number, pan: number): void {
    if (!this.ctx || volume <= 0.005) return;
    const now = this.ctx.currentTime;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    panner.connect(this.out);

    [
      [0.0, 932.33, 0.16],
      [0.2, 740.0, 0.28],
    ].forEach(([offset, freq, dur]) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0005, now + offset);
      g.gain.linearRampToValueAtTime(volume * 0.14, now + offset + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0005, now + offset + dur);
      osc.connect(g);
      g.connect(panner);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    });
  }

  /**
   * 誰もいない公園で勝手に揺れるブランコの金属軋み音。
   */
  public playSwingCreak(volume: number, pan: number): void {
    if (!this.ctx || volume <= 0.005) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(620 + Math.random() * 90, now);
    osc.frequency.exponentialRampToValueAtTime(480, now + 0.35);

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1100;
    bp.Q.value = 6.5;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0005, now);
    g.gain.linearRampToValueAtTime(volume * 0.09, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0005, now + 0.38);

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));

    osc.connect(bp);
    bp.connect(g);
    g.connect(panner);
    panner.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.4);
  }

  /**
   * 公園・窓の人影が消えた瞬間の不穏な冷気音・囁き気配。
   */
  public playEerieVanishCue(pan: number): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1600, now);
    bp.frequency.exponentialRampToValueAtTime(420, now + 0.45);
    bp.Q.value = 3.2;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0008, now + 0.48);

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));

    src.connect(bp);
    bp.connect(g);
    g.connect(panner);
    panner.connect(this.out);
    src.start(now, Math.random() * 0.5, 0.5);
  }

  /**
   * スタミナ低下時の苦しい息切れ呼吸音。
   */
  public updateBreathPant(dt: number, stamina: number, isSprinting: boolean): void {
    if (!this.ctx || !this.noiseBuffer) return;
    if (stamina >= 32) {
      this.pantTimer = 0;
      return;
    }
    this.pantTimer -= dt;
    if (this.pantTimer > 0) return;
    const exhaustion = 1 - stamina / 32;
    this.pantTimer = isSprinting ? 0.55 - exhaustion * 0.14 : 0.85 - exhaustion * 0.2;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 720;
    bp.Q.value = 2.0;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.03 + exhaustion * 0.05, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0005, now + 0.34);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.out);
    src.start(now, Math.random() * 0.8, 0.36);
  }

  /**
   * 毎フレーム呼び出され、追跡者の距離・チェイス状態に応じた心音・足音・BGMを更新する。
   */
  public updateProximity(
    dt: number,
    isChasing: boolean,
    nearestDist: number,
    nearestPan: number,
    chaserMoving: boolean
  ): void {
    if (!this.ctx || !this.chaseGain) return;
    const now = this.ctx.currentTime;

    // 1. 心音（42m 以内で鳴り始め接近で加速）
    if (nearestDist < 42) {
      const closeness = 1 - nearestDist / 42;
      const bpm = 62 + closeness * 108;
      this.heartbeatTimer -= dt;
      if (this.heartbeatTimer <= 0) {
        this.heartbeatTimer = 60 / bpm;
        this.triggerHeartbeat(0.04 + closeness * 0.22);
      }
    }

    // 2. 敵の重い足音（3D パンニング付き）
    if (chaserMoving && nearestDist < 48) {
      const interval = isChasing ? 0.28 : 0.56;
      this.enemyStepTimer -= dt;
      if (this.enemyStepTimer <= 0) {
        this.enemyStepTimer = interval;
        const vol = Math.max(0, (1 - nearestDist / 48) * (isChasing ? 0.3 : 0.16));
        this.triggerEnemyThud(vol, nearestPan);
      }
    }

    // 3. 青鬼オマージュのチェイスピアノ連打BGM
    const targetBgm = isChasing ? 0.85 : 0;
    this.chaseGain.gain.setTargetAtTime(targetBgm, now, isChasing ? 0.08 : 0.5);

    if (isChasing || this.chaseGain.gain.value > 0.03) {
      this.chaseStepTimer -= dt;
      if (this.chaseStepTimer <= 0) {
        this.chaseStepTimer = 0.155;
        // 緊迫感ある高音不協和連打
        const notes = [698.46, 739.99, 880.0, 739.99, 659.25, 739.99, 987.77, 739.99];
        const f = notes[this.chaseNoteIndex % notes.length];
        this.chaseNoteIndex++;

        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.11, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
        osc.connect(g);
        g.connect(this.chaseGain);
        osc.start(now);
        osc.stop(now + 0.145);

        if (this.chaseNoteIndex % 4 === 1) {
          const bass = this.ctx.createOscillator();
          bass.type = 'sawtooth';
          bass.frequency.setValueAtTime(92.5, now);
          const bg = this.ctx.createGain();
          bg.gain.setValueAtTime(0.09, now);
          bg.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
          bass.connect(bg);
          bg.connect(this.chaseGain);
          bass.start(now);
          bass.stop(now + 0.3);
        }
      }
    }
  }

  public playTrainRumble(level: number): void {
    if (!this.ctx || !this.noiseBuffer || this.trainAudioCooldown > 0) return;
    this.trainAudioCooldown = 1.0;
    setTimeout(() => {
      this.trainAudioCooldown = 0;
    }, 950);
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 160;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.06 * level, now + 0.3);
    g.gain.linearRampToValueAtTime(0.001, now + 0.9);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.out);
    src.start(now, 0, 0.95);
  }

  public playJumpscare(): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    if (this.chaseGain) this.chaseGain.gain.setValueAtTime(0, now);

    const freqs = [110, 116.5, 311.1, 622.25, 880];
    for (const f of freqs) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.linearRampToValueAtTime(f * 0.85, now + 0.85);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.11, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
      osc.connect(g);
      g.connect(this.out);
      osc.start(now);
      osc.stop(now + 0.88);
    }
  }

  public playStationClearChime(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.chaseGain) this.chaseGain.gain.setValueAtTime(0, now);

    const melody = [523.25, 659.25, 783.99, 1046.5];
    melody.forEach((f, idx) => {
      if (!this.ctx) return;
      const t = now + idx * 0.18;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.85);
      osc.connect(g);
      g.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.9);
    });
  }

  public playOniTeleport(): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.34);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.4);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(950, now);
    bp.frequency.exponentialRampToValueAtTime(280, now + 0.35);
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.16, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(this.out);
    src.start(now, 0, 0.4);
  }

  public playOniPulse(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(88, now + 0.55);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.62);
  }

  /**
   * オンライン対戦で鬼が気配パルスを発動した際、逃走者側に鳴る警告ソナー音。
   */
  public playPulseWarningForSurvivor(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [0, 0.22].forEach((offset, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(idx === 0 ? 310 : 240, now + offset);
      osc.frequency.exponentialRampToValueAtTime(92, now + offset + 0.32);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now + offset);
      g.gain.linearRampToValueAtTime(0.13, now + offset + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0008, now + offset + 0.36);
      osc.connect(g);
      g.connect(this.out);
      osc.start(now + offset);
      osc.stop(now + offset + 0.38);
    });
  }

  public playInfectionConvert(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [138.59, 146.83, 277.18].forEach((freq, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = idx === 2 ? 'sine' : 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.linearRampToValueAtTime(freq * 1.18, now + 0.45);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.12, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
      osc.connect(g);
      g.connect(this.out);
      osc.start(now);
      osc.stop(now + 0.55);
    });
  }

  public playOniBeam(awakened: boolean): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(awakened ? 420 : 280, now);
    osc.frequency.exponentialRampToValueAtTime(65, now + 0.34);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.38);

    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(110, now);
    sub.frequency.exponentialRampToValueAtTime(32, now + 0.28);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.2, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    sub.connect(sg);
    sg.connect(this.out);
    sub.start(now);
    sub.stop(now + 0.32);
  }

  public playOniLevelUp(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [164.81, 246.94, 329.63].forEach((freq, idx) => {
      if (!this.ctx) return;
      const t = now + idx * 0.08;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
      osc.connect(g);
      g.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.48);
    });
  }

  public playUiClick(): void {
    if (!this.ctx) this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.045);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  public playUiConfirm(): void {
    if (!this.ctx) this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [440, 659.25].forEach((freq, idx) => {
      if (!this.ctx) return;
      const t = now + idx * 0.055;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.08, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.connect(g);
      g.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.15);
    });
  }

  public playUiBack(): void {
    if (!this.ctx) this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(360, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.09);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.07, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  public playCountdownTick(isFinal = false): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isFinal ? 660 : 480, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  public playCountdownGo(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [523.25, 783.99, 1046.5].forEach((freq, idx) => {
      if (!this.ctx) return;
      const t = now + idx * 0.04;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.11, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      osc.connect(g);
      g.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.38);
    });
  }

  public playSkillReady(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1174.66, now + 0.055);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.065, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(g);
    g.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  public playDisguiseActivate(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [293.66, 392.0, 523.25, 349.23].forEach((freq, idx) => {
      if (!this.ctx) return;
      const t = now + idx * 0.065;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1100;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.085, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(filter);
      filter.connect(g);
      g.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.18);
    });
  }

  public playFinalPhaseCue(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [130.81, 146.83, 130.81].forEach((freq, idx) => {
      if (!this.ctx) return;
      const t = now + idx * 0.18;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 540;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      osc.connect(filter);
      filter.connect(g);
      g.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.3);
    });
  }

  public playDefeatCue(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [220, 196, 164.81, 110].forEach((freq, idx) => {
      if (!this.ctx) return;
      const t = now + idx * 0.16;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.11, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      osc.connect(g);
      g.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.38);
    });
  }

  public playStampCue(): void {
    if (!this.ctx) this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [659.25, 880].forEach((freq, idx) => {
      if (!this.ctx) return;
      const t = now + idx * 0.05;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.075, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(g);
      g.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.14);
    });
  }

  private triggerHeartbeat(volume: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [0, 0.16].forEach((offset, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(idx === 0 ? 58 : 48, now + offset);
      osc.frequency.exponentialRampToValueAtTime(28, now + offset + 0.12);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(volume * (idx === 0 ? 1 : 0.72), now + offset);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.14);
      osc.connect(g);
      g.connect(this.out);
      osc.start(now + offset);
      osc.stop(now + offset + 0.15);
    });
  }

  private triggerEnemyThud(volume: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.14);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(volume, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));

    osc.connect(g);
    g.connect(panner);
    panner.connect(this.out);
    osc.start(now);
    osc.stop(now + 0.17);
  }
}
