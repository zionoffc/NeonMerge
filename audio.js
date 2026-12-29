/**
 * audio.js — звуковые эффекты Neon Merge на встроенном Web Audio API.
 *
 * Внешние аудиофайлы не используются: все звуки синтезируются осцилляторами
 * и короткими шумовыми буферами.
 *
 *   MergeAudio.playDrop(level)  — мягкий «плюх» при сбросе шарика.
 *   MergeAudio.playMerge(level) — мелодичный колокольчик при слиянии;
 *                                 чем выше уровень, тем выше тон.
 *   MergeAudio.playUi()         — короткий отклик на переключение звука.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'neon-merge-sound-v1';
  const MASTER_VOLUME = 0.55;

  // Пентатоника от C5: каждая следующая ступень звучит выше предыдущей.
  // C5, D5, E5, G5, A5, C6, D6, E6, G6, A6
  const LEVEL_SEMITONES = Object.freeze([0, 2, 4, 7, 9, 12, 14, 16, 19, 21]);
  const BASE_FREQUENCY = 523.25; // C5

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  class MergeAudio {
    constructor() {
      this.enabled = this._loadPreference();
      this.ctx = null;
      this.master = null;
      this.compressor = null;
      this.noiseBuffer = null;
      this._unavailable = false;
    }

    /* ------------------------------------------------------------------ */
    /*  Настройки и состояние                                              */
    /* ------------------------------------------------------------------ */

    isEnabled() {
      return this.enabled;
    }

    toggle() {
      this.setEnabled(!this.enabled);
      return this.enabled;
    }

    setEnabled(value) {
      const next = Boolean(value);
      const wasEnabled = this.enabled;
      this.enabled = next;
      this._savePreference();

      if (!next) {
        // Плавно приглушаем уже звучащие ноты.
        if (this.ctx && this.master) {
          const now = this.ctx.currentTime;
          const current = Math.max(0.0001, this.master.gain.value || 0.0001);
          try {
            this.master.gain.cancelScheduledValues(now);
            this.master.gain.setValueAtTime(current, now);
            this.master.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
          } catch (_) {
            this.master.gain.value = 0.0001;
          }
        }
        return;
      }

      if (wasEnabled) return;

      const hadContext = Boolean(this.ctx);
      const ctx = this._ensureContext();
      if (ctx && this.master) {
        if (hadContext) {
          const now = ctx.currentTime;
          const current = Math.max(0.0001, this.master.gain.value || 0.0001);
          try {
            this.master.gain.cancelScheduledValues(now);
            this.master.gain.setValueAtTime(current, now);
            this.master.gain.exponentialRampToValueAtTime(MASTER_VOLUME, now + 0.08);
          } catch (_) {
            this.master.gain.value = MASTER_VOLUME;
          }
        } else {
          this.master.gain.value = MASTER_VOLUME;
        }
      }
    }

    _loadPreference() {
      try {
        return global.localStorage.getItem(STORAGE_KEY) !== 'off';
      } catch (_) {
        return true;
      }
    }

    _savePreference() {
      try {
        global.localStorage.setItem(STORAGE_KEY, this.enabled ? 'on' : 'off');
      } catch (_) {
        /* приватный режим — просто не запоминаем выбор */
      }
    }

    /* ------------------------------------------------------------------ */
    /*  Web Audio контекст                                                 */
    /* ------------------------------------------------------------------ */

    /**
     * Создаёт/возобновляет AudioContext. Вызывается из пользовательского
     * жеста (pointerdown/keydown/клик), чтобы браузер разрешил звук.
     */
    unlock() {
      if (!this.enabled || this._unavailable) return null;

      const ctx = this._ensureContext();
      if (ctx && ctx.state === 'suspended') {
        try {
          const resuming = ctx.resume();
          if (resuming && typeof resuming.catch === 'function') resuming.catch(() => {});
        } catch (_) {
          /* ignore */
        }
      }
      return ctx;
    }

    _ensureContext() {
      if (!this.enabled || this._unavailable) return null;
      if (this.ctx) return this.ctx;

      const AudioCtor = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtor) {
        this._unavailable = true;
        return null;
      }

      try {
        const ctx = new AudioCtor();
        const master = ctx.createGain();
        master.gain.value = MASTER_VOLUME;

        // Мягкий компрессор, чтобы серия слияний и комбо не перегружала звук.
        if (typeof ctx.createDynamicsCompressor === 'function') {
          const compressor = ctx.createDynamicsCompressor();
          compressor.threshold.value = -18;
          compressor.knee.value = 18;
          compressor.ratio.value = 4;
          compressor.attack.value = 0.004;
          compressor.release.value = 0.2;
          master.connect(compressor);
          compressor.connect(ctx.destination);
          this.compressor = compressor;
        } else {
          master.connect(ctx.destination);
        }

        this.ctx = ctx;
        this.master = master;
        this.noiseBuffer = this._createNoiseBuffer(ctx);
        return ctx;
      } catch (error) {
        console.warn('[Audio] Не удалось создать AudioContext:', error);
        this._unavailable = true;
        this.ctx = null;
        this.master = null;
        return null;
      }
    }

    _createNoiseBuffer(ctx) {
      const length = Math.max(1, Math.floor(ctx.sampleRate * 0.25));
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);

      // Мягкий «розоватый» шум: без резких высоких частот.
      let last = 0;
      for (let i = 0; i < length; i += 1) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.04 * white) / 1.04;
        data[i] = last * 3.4;
      }
      return buffer;
    }

    _time(ctx) {
      return ctx.currentTime + 0.006;
    }

    /* ------------------------------------------------------------------ */
    /*  Базовые голоса                                                     */
    /* ------------------------------------------------------------------ */

    _playTone(ctx, type, freqStart, freqEnd, time, duration, peak, attack = 0.012) {
      const t = Math.max(time, ctx.currentTime);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freqStart), t);
      if (freqEnd && freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + duration * 0.85);
      }

      const atk = Math.min(Math.max(0.004, attack), duration * 0.45);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + atk);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

      osc.connect(gain);
      gain.connect(this.master);
      osc.start(t);
      osc.stop(t + duration + 0.03);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch (_) {
          /* ignore */
        }
      };
    }

    _playNoise(ctx, time, duration, peak, filterType, freqStart, freqEnd, q = 0.7) {
      if (!this.noiseBuffer) return;

      const t = Math.max(time, ctx.currentTime);
      const source = ctx.createBufferSource();
      source.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.Q.value = q;
      filter.frequency.setValueAtTime(Math.max(40, freqStart), t);
      if (freqEnd) {
        filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t + duration);
      }

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + Math.min(0.016, duration * 0.3));
      gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

      source.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      source.start(t);
      source.stop(t + duration + 0.02);
      source.onended = () => {
        try {
          source.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch (_) {
          /* ignore */
        }
      };
    }

    /** Колокольчик: основной тон + мягкие обертоны, быстрое атака и спад. */
    _playBell(ctx, frequency, time, peak, duration) {
      const t = Math.max(time, ctx.currentTime);
      const freq = clamp(frequency, 80, 9000);

      const voice = ctx.createGain();
      voice.gain.setValueAtTime(0.0001, t);
      voice.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.012);
      voice.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak * 0.3), t + Math.min(0.14, duration * 0.36));
      voice.gain.exponentialRampToValueAtTime(0.0001, t + duration);
      voice.connect(this.master);

      const partials = [
        { type: 'sine', ratio: 1, amp: 1, detune: 0 },
        { type: 'sine', ratio: 2, amp: 0.2, detune: 3 },
        { type: 'triangle', ratio: 3, amp: 0.045, detune: -4 },
      ];

      const oscillators = partials.map((partial, index) => {
        const osc = ctx.createOscillator();
        const partialGain = ctx.createGain();
        osc.type = partial.type;
        osc.frequency.setValueAtTime(clamp(freq * partial.ratio, 40, 12000), t);
        if (partial.detune) osc.detune.setValueAtTime(partial.detune, t);
        partialGain.gain.value = partial.amp;
        osc.connect(partialGain);
        partialGain.connect(voice);
        osc.start(t);
        osc.stop(t + duration + 0.05);

        if (index === partials.length - 1) {
          osc.onended = () => {
            try {
              oscillators.forEach((node) => node.disconnect());
              voice.disconnect();
            } catch (_) {
              /* ignore */
            }
          };
        }
        return osc;
      });
    }

    /* ------------------------------------------------------------------ */
    /*  Игровые звуки                                                      */
    /* ------------------------------------------------------------------ */

    /** Мягкий звук сброса шарика. Чем крупнее объект, тем ниже «плюх». */
    playDrop(level = 0) {
      if (!this.enabled) return false;
      const ctx = this._ensureContext();
      if (!ctx) return false;

      const t = this._time(ctx);
      const lvl = clamp(Number(level) || 0, 0, 9);
      const start = 520 - Math.min(lvl, 5) * 22;

      this._playTone(ctx, 'sine', start, Math.max(160, start * 0.44), t, 0.22, 0.095, 0.018);
      this._playTone(ctx, 'triangle', start * 0.5, Math.max(100, start * 0.25), t + 0.012, 0.16, 0.03, 0.012);
      this._playNoise(ctx, t, 0.16, 0.028, 'lowpass', 1100, 340, 0.4);
      return true;
    }

    /**
     * Мелодичный звук слияния. level — уровень получившегося шарика (0..9):
     * чем он выше, тем выше нота и богаче «искры».
     */
    playMerge(level = 0) {
      if (!this.enabled) return false;
      const ctx = this._ensureContext();
      if (!ctx) return false;

      const idx = clamp(Math.round(Number(level) || 0), 0, LEVEL_SEMITONES.length - 1);
      const frequency = BASE_FREQUENCY * Math.pow(2, LEVEL_SEMITONES[idx] / 12);
      const t = this._time(ctx);

      // Высокие ноты звучат чуть тише и короче, чтобы не быть резкими.
      const peak = 0.155 - idx * 0.0052;
      const decay = 0.62 - idx * 0.025;

      this._playBell(ctx, frequency, t, peak, decay);
      this._playBell(ctx, frequency * 1.5, t + 0.058, peak * 0.5, decay * 0.86);

      if (idx >= 6) {
        this._playBell(ctx, frequency * 2, t + 0.112, peak * 0.4, decay * 0.8);
      }
      if (idx >= 8) {
        this._playBell(ctx, frequency * 1.25, t + 0.168, peak * 0.34, decay);
        this._playBell(ctx, frequency * 2.5, t + 0.224, peak * 0.24, decay * 0.8);
      }

      // Лёгкая воздушная «искра» после колокольчика.
      this._playNoise(
        ctx,
        t,
        0.2,
        0.016 + idx * 0.0014,
        'bandpass',
        Math.min(5200, frequency * 2.1),
        Math.min(7600, frequency * 3.2),
        1.1
      );

      return true;
    }

    /** Короткий мягкий отклик интерфейса (например, включение звука). */
    playUi() {
      if (!this.enabled) return false;
      const ctx = this._ensureContext();
      if (!ctx) return false;

      const t = this._time(ctx);
      this._playTone(ctx, 'sine', 740, 980, t, 0.1, 0.06, 0.008);
      this._playTone(ctx, 'sine', 1480, 1960, t + 0.012, 0.08, 0.018, 0.006);
      return true;
    }
  }

  global.MergeAudio = new MergeAudio();
  global.MergeAudioClass = MergeAudio;
})(window);
