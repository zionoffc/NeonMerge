/**
 * game.js — игровая логика «Merge Master» на Matter.js.
 *
 * Ответственность модуля:
 *   • физика стакана и шаров (Matter.js);
 *   • прицеливание удержанием и сброс по отпусканию;
 *   • слияние двух одинаковых объектов в следующий уровень;
 *   • частицы, всплывающие очки, тряска камеры;
 *   • проверка линии проигрыша и экран окончания раунда;
 *   • отрисовка всего мира на Canvas 2D.
 *
 * Бустеры подключаются через boosters.js и общаются с игрой только через
 * публичные методы: findFruitAt, removeFruit, shakeGlass, showToast и др.
 */
(function (global) {
  'use strict';

  const CFG = global.MERGE_CONFIG;
  if (!CFG) return;

  // Если CDN Matter.js недоступен, boot() покажет понятное сообщение, а не
  // уронит страницу молча.
  const M = global.Matter || null;
  const { LEVELS, WORLD, RULES, PHYSICS, MAX_LEVEL } = CFG;
  const Engine = M ? M.Engine : null;
  const Composite = M ? M.Composite : null;
  const Bodies = M ? M.Bodies : null;
  const Body = M ? M.Body : null;
  const Events = M ? M.Events : null;

  const TAU = Math.PI * 2;
  const STEP_MS = 1000 / 60;
  const MAX_STEPS_PER_FRAME = 4;
  const JAR_RADIUS = 16;
  // 40 граней вместо Bodies.circle: тот ограничивает число сторон радиусом
  // (у вишни их было бы всего 16), из-за чего шары «спотыкались» о грани и
  // самопроизвольно укатывались в сторону. 40-угольник ведёт себя как круг.
  const CIRCLE_SIDES = 40;
  const BEST_KEY = 'merge-master-best-v1';
  const REVIVE_REMOVE_COUNT = 4;
  const COMBO_WINDOW_MS = 2000;
  const COMBO_POPUP_MS = 1350;

  const EMOJI_FONT = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';
  const UI_FONT = '"Manrope", "Segoe UI", sans-serif';

  /* ------------------------------------------------------------------ */
  /*  Вспомогательные функции                                            */
  /* ------------------------------------------------------------------ */

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function hexToRgb(hex) {
    const value = String(hex).replace('#', '');
    const full = value.length === 3
      ? value.split('').map((c) => c + c).join('')
      : value;
    const num = parseInt(full, 16) || 0;
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255,
    };
  }

  function rgba(hex, alpha) {
    const { r, g, b } = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function mixHex(a, b, amount) {
    const ca = hexToRgb(a);
    const cb = hexToRgb(b);
    const t = clamp(amount, 0, 1);
    const r = Math.round(ca.r + (cb.r - ca.r) * t);
    const g = Math.round(ca.g + (cb.g - ca.g) * t);
    const bl = Math.round(ca.b + (cb.b - ca.b) * t);
    return `rgb(${r}, ${g}, ${bl})`;
  }

  /** Контур внутренней области стакана (для фона и обрезки). */
  function traceJarInterior(ctx) {
    const { left, right, jarTop, floorY } = WORLD;
    ctx.beginPath();
    ctx.moveTo(left, jarTop);
    ctx.lineTo(left, floorY - JAR_RADIUS);
    ctx.quadraticCurveTo(left, floorY, left + JAR_RADIUS, floorY);
    ctx.lineTo(right - JAR_RADIUS, floorY);
    ctx.quadraticCurveTo(right, floorY, right, floorY - JAR_RADIUS);
    ctx.lineTo(right, jarTop);
    ctx.closePath();
  }

  /** Прямоугольник со скруглёнными углами (без зависимости от ctx.roundRect). */
  function traceRoundRect(ctx, x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /** Контур неоновой стеклянной стенки (линия проходит по внешней стороне коллизии). */
  function traceJarGlass(ctx) {
    const gx = WORLD.left - 2;
    const gx2 = WORLD.right + 2;
    const gTop = WORLD.jarTop;
    const gBottom = WORLD.floorY + 2;
    const gr = JAR_RADIUS + 2;

    ctx.beginPath();
    ctx.moveTo(gx, gTop);
    ctx.lineTo(gx, gBottom - gr);
    ctx.quadraticCurveTo(gx, gBottom, gx + gr, gBottom);
    ctx.lineTo(gx2 - gr, gBottom);
    ctx.quadraticCurveTo(gx2, gBottom, gx2, gBottom - gr);
    ctx.lineTo(gx2, gTop);
  }

  /* ------------------------------------------------------------------ */
  /*  Игра                                                               */
  /* ------------------------------------------------------------------ */

  class MergeGame {
    constructor() {
      this.dom = {
        app: document.getElementById('app'),
        stage: document.getElementById('stage'),
        canvas: document.getElementById('gameCanvas'),
        score: document.getElementById('score'),
        best: document.getElementById('bestScore'),
        soundToggle: document.getElementById('soundToggle'),
        comboPop: document.getElementById('comboPop'),
        comboPopTitle: document.getElementById('comboPopTitle'),
        comboPopBonus: document.getElementById('comboPopBonus'),
        nextChip: document.getElementById('nextChip'),
        nextEmoji: document.getElementById('nextPreview'),
        dangerVignette: document.getElementById('dangerVignette'),
        gestureHint: document.getElementById('gestureHint'),
        modeBanner: document.getElementById('modeBanner'),
        toast: document.getElementById('toast'),
        overlay: document.getElementById('gameOver'),
        finalScore: document.getElementById('finalScore'),
        finalBest: document.getElementById('finalBest'),
        recordBadge: document.getElementById('recordBadge'),
        reviveBtn: document.getElementById('reviveBtn'),
        restartBtn: document.getElementById('restartBtn'),
        challengeBtn: document.getElementById('challengeBtn'),
      };

      this.ctx = this.dom.canvas.getContext('2d');
      this.view = { scale: 1, offsetX: 0, offsetY: 0, dpr: 1, cssW: 1, cssH: 1 };
      this.reduceMotion = Boolean(
        global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches
      );

      this.state = 'idle'; // idle | playing | gameover
      this.fruits = new Set();
      this.pendingMerges = [];
      this.particles = [];

      this.clock = 0;
      this.lastFrameTime = 0;
      this.accumulator = 0;

      this.score = 0;
      this.best = this._loadBest();
      this.bestAtStart = this.best;

      this.currentLevel = null;
      this.nextLevel = 0;
      this.nextDropAt = 0;

      this.aimX = WORLD.width / 2;
      this.aiming = false;
      this.aimPointerId = null;
      this.keyAiming = false;
      this.keyDropHeld = false;

      this.danger = 0;
      this.dangerTarget = 0;
      this.camera = { trauma: 0, time: 0 };
      this.onboarding = false;
      this._toastTimer = 0;
      this._scoreAnimation = null;
      this._vignetteOpacity = 0;

      // Комбо: серия слияний, каждое следующее — не позже 2 секунд после прошлого.
      this.comboCount = 0;
      this.lastMergeAt = -Infinity;
      this._comboPopTimer = 0;

      // «Вторая жизнь» за рекламу: доступна один раз за партию.
      this.reviveAvailable = true;
      this.reviveLoading = false;
      this._roundToken = 0;

      // Telegram WebApp и синхронизация рекорда с CloudStorage.
      this.tg = null;
      this._cloudApi = null;
      this._cloudReady = false;
      this._cloudDirty = false;
      this._cloudSaveTimer = 0;
      this._cloudLoadTimer = 0;

      this._loop = this._loop.bind(this);

      this._setupTelegram();
      this._initPhysics();
      this._bindUi();
      this._bindInput();
      this._bindResize();
      this._handleResize();

      global.Boosters.init(this);
      this.restart({ firstRun: true });

      global.requestAnimationFrame(this._loop);
    }

    /* ================================================================ */
    /*  Инициализация                                                    */
    /* ================================================================ */

    _setupTelegram() {
      const tg = global.Telegram && global.Telegram.WebApp;
      if (!tg) return;

      // ready() и expand() вызываются всегда, когда доступен Telegram.WebApp.
      // Вне Telegram официальный скрипт-safe: ошибки не ломают игру.
      try {
        if (typeof tg.ready === 'function') tg.ready();
        if (typeof tg.expand === 'function') tg.expand();
      } catch (error) {
        console.warn('[Telegram WebApp] ready/expand:', error);
      }

      // В обычном браузере скрипт Telegram тоже создаёт WebApp, но с
      // platform === 'unknown' и пустым initData. Там CloudStorage недоступен,
      // поэтому рекорд хранится в localStorage.
      const insideTelegram = Boolean(
        tg.initData ||
        (tg.platform && tg.platform !== 'unknown') ||
        (tg.initDataUnsafe && Object.keys(tg.initDataUnsafe).length > 0)
      );
      if (!insideTelegram) return;

      this.tg = tg;

      try {
        if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor('#050611');
        if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor('#050611');

        if (
          typeof tg.isVersionAtLeast === 'function' &&
          tg.isVersionAtLeast('7.7') &&
          typeof tg.disableVerticalSwipes === 'function'
        ) {
          tg.disableVerticalSwipes();
        }

        const applyViewport = () => {
          const height = Number(tg.viewportStableHeight) || 0;
          if (height > 0 && this.dom.app) {
            this.dom.app.style.height = `${height}px`;
            this._handleResize();
          }
        };

        applyViewport();

        if (typeof tg.onEvent === 'function') {
          tg.onEvent('viewportChanged', applyViewport);
        }
      } catch (error) {
        // В старой версии клиента просто продолжаем в браузерном режиме.
        console.warn('[Telegram WebApp]', error);
      }

      // Рекорд: Telegram CloudStorage + локальный кэш/fallback.
      this._initCloudBest(tg);
    }

    /* ================================================================ */
    /*  Рекорд: Telegram CloudStorage + localStorage fallback            */
    /* ================================================================ */

    _initCloudBest(tg) {
      const storage = tg && tg.CloudStorage;
      const canGet = Boolean(storage && typeof storage.getItem === 'function');
      const canSet = Boolean(storage && typeof storage.setItem === 'function');
      if (!canGet && !canSet) return; // остаётся localStorage

      this._cloudApi = storage;
      this._cloudReady = false;
      this._cloudDirty = false;

      if (!canGet) {
        this._cloudReady = true;
        return;
      }

      let settled = false;

      const finishLoad = (error, value) => {
        if (settled) return;
        settled = true;

        if (this._cloudLoadTimer) {
          global.clearTimeout(this._cloudLoadTimer);
          this._cloudLoadTimer = 0;
        }
        this._cloudReady = true;

        const remote = (!error && value !== undefined && value !== null && value !== '')
          ? parseInt(value, 10)
          : NaN;
        const hasRemote = Number.isFinite(remote) && remote > 0;

        if (hasRemote) this._applyRemoteBest(remote);

        // Если в облаке пусто, произошла ошибка или локальный рекорд выше —
        // отправляем актуальное значение наверх (миграция из localStorage).
        const shouldUpload = canSet && (
          this._cloudDirty ||
          (this.best > 0 && (!hasRemote || this.best > remote))
        );

        if (shouldUpload) {
          if (this._cloudSaveTimer) {
            global.clearTimeout(this._cloudSaveTimer);
            this._cloudSaveTimer = 0;
          }
          this._cloudDirty = false;
          this._writeBestToCloud();
        }
      };

      try {
        // Страховка, если CloudStorage не ответит (сеть или старый клиент).
        this._cloudLoadTimer = global.setTimeout(() => {
          finishLoad(new Error('CloudStorage timeout'), undefined);
        }, 5000);

        storage.getItem(BEST_KEY, (error, value) => finishLoad(error, value));
      } catch (error) {
        finishLoad(error, undefined);
      }
    }

    /** Применяет рекорд из облака, не затирая уже достигнутый локальный. */
    _applyRemoteBest(remote) {
      if (!Number.isFinite(remote) || remote <= 0) return;

      const previousBest = this.best;
      if (remote > this.best) this.best = remote;
      if (remote > this.bestAtStart) this.bestAtStart = remote;

      if (this.best !== previousBest) this._saveBestLocal();

      this._updateBestUI();
      this._syncOverlayBest();
    }

    _saveBestLocal() {
      try {
        global.localStorage.setItem(BEST_KEY, String(this.best));
      } catch (_) {
        /* приватный режим или отключённое хранилище — не критично */
      }
    }

    _saveBest() {
      this._saveBestLocal();
      this._queueCloudBestSave();
    }

    /** Отложенная запись в CloudStorage, чтобы не спамить API на каждом слиянии. */
    _queueCloudBestSave() {
      const storage = this._cloudApi;
      if (!storage || typeof storage.setItem !== 'function') return;

      this._cloudDirty = true;
      if (this._cloudSaveTimer) global.clearTimeout(this._cloudSaveTimer);

      this._cloudSaveTimer = global.setTimeout(() => {
        this._cloudSaveTimer = 0;
        if (!this._cloudReady) return; // отправим после завершения getItem
        this._cloudDirty = false;
        this._writeBestToCloud();
      }, 900);
    }

    _writeBestToCloud() {
      const storage = this._cloudApi;
      if (!storage || typeof storage.setItem !== 'function') return;
      if (!this._cloudReady || this.best <= 0) return;

      try {
        storage.setItem(BEST_KEY, String(this.best), (error) => {
          if (error) console.warn('[CloudStorage] Не удалось сохранить рекорд:', error);
        });
      } catch (error) {
        console.warn('[CloudStorage] setItem:', error);
      }
    }

    /** Немедленно отправляет отложенный рекорд (при game over / сворачивании). */
    _flushCloudBestSave() {
      if (this._cloudSaveTimer) {
        global.clearTimeout(this._cloudSaveTimer);
        this._cloudSaveTimer = 0;
      }
      if (!this._cloudDirty || !this._cloudReady) return;

      this._cloudDirty = false;
      this._writeBestToCloud();
    }

    _haptic(style) {
      const tg = this.tg;
      if (!tg || !tg.HapticFeedback) return;
      try {
        tg.HapticFeedback.impactOccurred(style || 'light');
      } catch (_) {
        /* haptic — необязательная возможность */
      }
    }

    _initPhysics() {
      this.engine = Engine.create({ enableSleeping: false });
      this.engine.gravity.x = 0;
      this.engine.gravity.y = PHYSICS.gravityY;
      this.engine.positionIterations = 8;
      this.engine.velocityIterations = 6;
      this.engine.constraintIterations = 2;
      this.world = this.engine.world;

      // Высокие статичные стенки не дают шарам вылететь наружу даже при тряске.
      const t = WORLD.wallThickness;
      const wallTop = -600;
      const height = WORLD.floorY - wallTop;
      const options = {
        isStatic: true,
        label: 'wall',
        restitution: PHYSICS.wallRestitution,
        friction: PHYSICS.wallFriction,
        frictionStatic: 0.6,
      };

      const leftWall = Bodies.rectangle(WORLD.left - t / 2, wallTop + height / 2, t, height, options);
      const rightWall = Bodies.rectangle(WORLD.right + t / 2, wallTop + height / 2, t, height, options);
      const floor = Bodies.rectangle(WORLD.width / 2, WORLD.floorY + t / 2, WORLD.width + t * 2, t, options);

      this.walls = [leftWall, rightWall, floor];
      Composite.add(this.world, this.walls);

      Events.on(this.engine, 'collisionStart', (event) => this._onCollisionStart(event));
    }

    _bindUi() {
      this.dom.restartBtn.addEventListener('click', () => this.restart());
      if (this.dom.reviveBtn) {
        this.dom.reviveBtn.addEventListener('click', () => this._onReviveClick());
      }
      if (this.dom.challengeBtn) {
        this.dom.challengeBtn.addEventListener('click', () => this._challengeFriend());
      }
      if (this.dom.soundToggle) {
        this.dom.soundToggle.addEventListener('click', () => this._toggleSound());
      }
      this._syncSoundUI();

      // Web Audio можно запустить только из пользовательского жеста, поэтому
      // «будим» AudioContext при первом касании/клике/нажатии клавиши.
      const unlockAudio = () => {
        if (global.MergeAudio) global.MergeAudio.unlock();
      };
      global.addEventListener('pointerdown', unlockAudio, { passive: true });
      global.addEventListener('keydown', unlockAudio);

      // Досохраняем рекорд в CloudStorage, если игрок свернул Mini App.
      const flushBest = () => {
        this._saveBestLocal();
        this._flushCloudBestSave();
      };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushBest();
      });
      global.addEventListener('pagehide', flushBest);
    }

    /* ================================================================ */
    /*  Звук                                                             */
    /* ================================================================ */

    _syncSoundUI() {
      const btn = this.dom.soundToggle;
      if (!btn) return;

      const enabled = Boolean(global.MergeAudio && global.MergeAudio.isEnabled());
      btn.classList.toggle('is-muted', !enabled);
      btn.setAttribute('aria-pressed', String(enabled));
      btn.setAttribute('aria-label', enabled ? 'Выключить звук' : 'Включить звук');
      btn.title = enabled ? 'Звук включён' : 'Звук выключен';
    }

    _toggleSound() {
      const audio = global.MergeAudio;
      if (!audio) return;

      const enabled = audio.toggle();
      this._syncSoundUI();

      if (enabled) {
        audio.unlock();
        audio.playUi();
      }

      this.showToast(enabled ? 'Звук включён' : 'Звук выключен', 1200);
    }

    _playDropSound(level) {
      if (global.MergeAudio) global.MergeAudio.playDrop(level);
    }

    _playMergeSound(level) {
      if (global.MergeAudio) global.MergeAudio.playMerge(level);
    }

    /* ================================================================ */
    /*  Вызов другу через Telegram                                      */
    /* ================================================================ */

    _challengeFriend() {
      if (!this.tg) {
        this.showToast('Бросить вызов другу можно внутри Telegram', 2000);
        return;
      }

      const switchInlineQuery = global.Telegram && global.Telegram.WebApp
        ? global.Telegram.WebApp.switchInlineQuery
        : null;

      if (typeof switchInlineQuery !== 'function') {
        this.showToast('Обновите Telegram, чтобы бросить вызов', 2000);
        return;
      }

      const score = this.score;

      try {
        global.Telegram?.WebApp?.switchInlineQuery?.(
          `Я набрал ${score} очков в Neon Merge! Сможешь побить мой рекорд?`,
          ['users', 'groups', 'channels']
        );
      } catch (error) {
        console.warn('[Telegram] switchInlineQuery:', error);
        this.showToast('Не удалось открыть выбор чата', 2000);
      }
    }

    _bindResize() {
      if (typeof global.ResizeObserver === 'function') {
        this._resizeObserver = new global.ResizeObserver(() => this._handleResize());
        this._resizeObserver.observe(this.dom.stage);
      }
      global.addEventListener('resize', () => this._handleResize());
      global.addEventListener('orientationchange', () => {
        global.setTimeout(() => this._handleResize(), 120);
      });
    }

    _handleResize() {
      // Берём именно canvas: он лежит внутри рамки сцены и совпадает с ним по
      // координатам указателя, поэтому масштаб и offset получаются точными.
      const rect = this.dom.canvas.getBoundingClientRect();
      const cssW = Math.max(1, rect.width);
      const cssH = Math.max(1, rect.height);
      const dpr = Math.min(global.devicePixelRatio || 1, 2);
      const scale = Math.min(cssW / WORLD.width, cssH / WORLD.height);

      this.view = {
        scale,
        offsetX: (cssW - WORLD.width * scale) / 2,
        offsetY: (cssH - WORLD.height * scale) / 2,
        dpr,
        cssW,
        cssH,
      };

      const canvas = this.dom.canvas;
      const pixelW = Math.max(1, Math.round(cssW * dpr));
      const pixelH = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
      }
    }

    _clientToWorld(clientX, clientY) {
      const rect = this.dom.canvas.getBoundingClientRect();
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      const scale = Math.min(w / WORLD.width, h / WORLD.height);
      const offsetX = (w - WORLD.width * scale) / 2;
      const offsetY = (h - WORLD.height * scale) / 2;

      return {
        x: (clientX - rect.left - offsetX) / scale,
        y: (clientY - rect.top - offsetY) / scale,
      };
    }

    /* ================================================================ */
    /*  Раунд                                                            */
    /* ================================================================ */

    restart({ firstRun = false } = {}) {
      this._roundToken += 1;
      this.cancelAim();

      // Убираем все шары и эффекты, оставляя статичные стенки.
      for (const body of this.fruits) {
        body.game.removed = true;
        Composite.remove(this.world, body);
      }
      this.fruits.clear();
      this.pendingMerges.length = 0;
      this.particles.length = 0;
      Engine.clear(this.engine);

      this.accumulator = 0;
      this.clock = 0;
      this.state = 'playing';
      this.score = 0;
      this.bestAtStart = this.best;
      this.best = Math.max(this.best, 0);

      this.currentLevel = CFG.pickDropLevel();
      this.nextLevel = CFG.pickDropLevel();
      this.nextDropAt = 0;
      this.aimX = WORLD.width / 2;
      this._clampAimToCurrent();

      this.onboarding = Boolean(firstRun);
      this.reviveAvailable = true;
      this.reviveLoading = false;
      this._resetCombo();
      this.danger = 0;
      this.dangerTarget = 0;
      this.camera.trauma = 0;
      this.camera.time = 0;
      this._vignetteOpacity = 0;
      this.dom.dangerVignette.style.opacity = '0';
      this.dom.overlay.hidden = true;
      this.dom.app.classList.remove('is-gameover');
      this._updateReviveButton();

      if (this._toastTimer) {
        global.clearTimeout(this._toastTimer);
        this._toastTimer = 0;
      }
      this.dom.toast.classList.remove('is-visible', 'is-overlay');

      if (this._scoreAnimation) {
        this._scoreAnimation.cancel();
        this._scoreAnimation = null;
      }

      this._updateScoreUI(false);
      this._updateBestUI();
      this._updateNextUI(false);

      global.Boosters.reset();
      this._syncOverlays();

      if (!firstRun) {
        this.dom.canvas.focus({ preventScroll: true });
      }
    }

    _loadBest() {
      try {
        const value = parseInt(global.localStorage.getItem(BEST_KEY), 10);
        return Number.isFinite(value) && value > 0 ? value : 0;
      } catch (_) {
        return 0;
      }
    }

    _syncOverlayBest() {
      if (!this.dom.finalBest || !this.dom.recordBadge) return;
      this.dom.finalBest.textContent = CFG.formatScore(this.best);
      this.dom.recordBadge.hidden = !(this.score > this.bestAtStart);
    }

    _endGame() {
      if (this.state !== 'playing') return;

      this.state = 'gameover';
      this.cancelAim();
      this._resetCombo();
      global.Boosters.onGameOver();
      this.accumulator = 0;

      if (this.score > this.best) {
        this.best = this.score;
        this._saveBest();
      }
      this._updateBestUI();
      this._flushCloudBestSave();

      this.dom.finalScore.textContent = CFG.formatScore(this.score);
      this._syncOverlayBest();
      this.reviveLoading = false;
      this.dom.overlay.hidden = false;
      this.dom.app.classList.add('is-gameover');
      this._updateReviveButton();
      this._syncOverlays();
      this._haptic('heavy');

      global.setTimeout(() => {
        if (this.state !== 'gameover') return;
        const target = this.dom.reviveBtn && !this.dom.reviveBtn.hidden
          ? this.dom.reviveBtn
          : this.dom.restartBtn;
        target.focus({ preventScroll: true });
      }, 70);
    }

    /* ================================================================ */
    /*  «Вторая жизнь» за рекламу                                        */
    /* ================================================================ */

    _updateReviveButton() {
      const btn = this.dom.reviveBtn;
      if (!btn) return;

      const visible = this.state === 'gameover' && this.reviveAvailable;
      const loading = visible && this.reviveLoading;

      btn.hidden = !visible;
      btn.disabled = !visible || loading;
      btn.classList.toggle('is-loading', loading);
      btn.setAttribute('aria-busy', String(loading));
    }

    _onReviveClick() {
      if (this.state !== 'gameover' || !this.reviveAvailable || this.reviveLoading) return;

      if (typeof global.showRewardedAd !== 'function') {
        this.showToast('Не удалось загрузить рекламу', 2300);
        return;
      }

      const token = this._roundToken;
      this.reviveLoading = true;
      this._updateReviveButton();

      const onAdFailed = () => {
        if (token !== this._roundToken) return;
        this.reviveLoading = false;
        this._updateReviveButton();
        if (this.state === 'gameover' && this.dom.reviveBtn && !this.dom.reviveBtn.hidden) {
          this.dom.reviveBtn.focus({ preventScroll: true });
        }
      };

      let request;
      try {
        // showRewardedAd вызывается синхронно из клика — это важно для SDK.
        request = global.showRewardedAd(() => this._reviveNow(token));
      } catch (error) {
        console.warn('[Revive] Не удалось запустить рекламу:', error);
        this.showToast('Не удалось загрузить рекламу', 2300);
        onAdFailed();
        return;
      }

      if (request && typeof request.then === 'function') {
        request.then(
          (rewarded) => {
            if (rewarded) this._reviveNow(token);
            else onAdFailed();
          },
          () => onAdFailed()
        );
      }
    }

    /**
     * Убирает 4 самых верхних шарика, сбрасывает таймеры линии проигрыша
     * и возвращает игрока в игру. Вызывается только после успешной рекламы.
     */
    _reviveNow(token) {
      if (this.state !== 'gameover' || !this.reviveAvailable) return;
      if (token !== undefined && token !== this._roundToken) return;

      // Меняем токен: повторный колбэк рекламы или клик уже ничего не сделают.
      this._roundToken += 1;
      this.reviveAvailable = false;
      this.reviveLoading = false;

      // «Верхние» — те, чей верхний край выше всего (center.y - radius).
      const topFruits = Array.from(this.fruits)
        .sort((a, b) => (a.position.y - a.circleRadius) - (b.position.y - b.circleRadius))
        .slice(0, REVIVE_REMOVE_COUNT);

      for (const body of topFruits) {
        const data = LEVELS[body.game.level];
        const { x, y } = body.position;
        this._removeFruitBody(body);
        this._spawnEraseBurst(x, y, data.radius, data.color);
      }

      this.pendingMerges.length = 0;
      for (const body of this.fruits) {
        body.game.overLineMs = 0;
        body.game.mergeQueued = false;
      }

      // Старые пары столкновений могли ссылаться на удалённые шары.
      Engine.clear(this.engine);

      this.accumulator = 0;
      this.danger = 0;
      this.dangerTarget = 0;
      this._vignetteOpacity = 0;
      this.dom.dangerVignette.style.opacity = '0';
      this.camera.trauma = 0;
      this._resetCombo();
      this.state = 'playing';

      // Если раунд оборвался во время кулдауна — сразу выдаём следующий шар.
      if (this.currentLevel === null) this.nextDropAt = this.clock;

      this.dom.overlay.hidden = true;
      this.dom.app.classList.remove('is-gameover');
      this._updateReviveButton();
      this.cancelAim();
      global.Boosters.onRevive();
      this._syncOverlays();

      this._addCameraShake(0.5);
      this._haptic('medium');
      this.showToast(
        topFruits.length > 0
          ? 'Вторая жизнь! Верхние шарики убраны'
          : 'Вторая жизнь! Продолжаем игру',
        1900
      );

      this.dom.canvas.focus({ preventScroll: true });
    }

    /* ================================================================ */
    /*  Ввод: указатель, клавиатура                                      */
    /* ================================================================ */

    _bindInput() {
      const canvas = this.dom.canvas;

      canvas.addEventListener('pointerdown', (event) => this._onPointerDown(event));
      canvas.addEventListener('pointermove', (event) => this._onPointerMove(event));
      canvas.addEventListener('pointerup', (event) => this._onPointerUp(event));
      canvas.addEventListener('pointercancel', (event) => this._onPointerCancel(event));
      canvas.addEventListener('lostpointercapture', (event) => this._onLostPointerCapture(event));
      canvas.addEventListener('contextmenu', (event) => event.preventDefault());

      global.addEventListener('keydown', (event) => this._onKeyDown(event));
      global.addEventListener('keyup', (event) => this._onKeyUp(event));
      global.addEventListener('blur', () => this.cancelAim());
    }

    _onPointerDown(event) {
      if (this.state !== 'playing') return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;

      const point = this._clientToWorld(event.clientX, event.clientY);

      // В режиме бустера «Удалить» касание выбирает объект, а не цель.
      if (global.Boosters.isEraseMode()) {
        event.preventDefault();
        global.Boosters.handleFieldPress(point.x, point.y);
        return;
      }

      if (this.currentLevel === null || this.aimPointerId !== null) return;

      event.preventDefault();
      this.aimPointerId = event.pointerId;
      try {
        this.dom.canvas.setPointerCapture(event.pointerId);
      } catch (_) {
        /* синтетические события могут не поддерживать захват */
      }

      this.keyAiming = false;
      this.keyDropHeld = false;
      this._setAimX(point.x);
      this._syncAimState();
      this.dom.canvas.focus({ preventScroll: true });
    }

    _onPointerMove(event) {
      if (this.state !== 'playing') return;

      const point = this._clientToWorld(event.clientX, event.clientY);

      if (event.pointerId === this.aimPointerId) {
        event.preventDefault();
        this._setAimX(point.x);
        return;
      }

      // Мышь без зажатия просто перемещает будущий объект (без пунктира).
      if (
        event.pointerType === 'mouse' &&
        !global.Boosters.isEraseMode() &&
        this.aimPointerId === null &&
        this.currentLevel !== null
      ) {
        this._setAimX(point.x);
      }
    }

    _onPointerUp(event) {
      if (event.pointerId !== this.aimPointerId) return;

      event.preventDefault();
      const point = this._clientToWorld(event.clientX, event.clientY);
      const pointerId = this.aimPointerId;

      this.aimPointerId = null;
      this._releasePointerCapture(pointerId);

      if (this.state === 'playing' && this.currentLevel !== null) {
        this._setAimX(point.x);
        this._dropCurrent();
      } else {
        this._syncAimState();
      }
    }

    _onPointerCancel(event) {
      if (event.pointerId !== this.aimPointerId) return;
      const pointerId = this.aimPointerId;
      this.aimPointerId = null;
      this._releasePointerCapture(pointerId);
      this._syncAimState();
    }

    _onLostPointerCapture(event) {
      if (event.pointerId !== this.aimPointerId) return;
      this.aimPointerId = null;
      this._syncAimState();
    }

    _releasePointerCapture(pointerId) {
      try {
        if (this.dom.canvas.hasPointerCapture(pointerId)) {
          this.dom.canvas.releasePointerCapture(pointerId);
        }
      } catch (_) {
        /* ignore */
      }
    }

    cancelAim() {
      const pointerId = this.aimPointerId;
      this.aimPointerId = null;
      if (pointerId !== null) this._releasePointerCapture(pointerId);
      this.keyAiming = false;
      this.keyDropHeld = false;
      this._syncAimState();
    }

    _syncAimState() {
      this.aiming = this.aimPointerId !== null || this.keyAiming || this.keyDropHeld;
      this.dom.stage.classList.toggle('is-aiming', this.aiming);
    }

    _setAimX(x) {
      const radius = this.currentLevel === null ? LEVELS[0].radius : LEVELS[this.currentLevel].radius;
      const margin = radius + 2;
      this.aimX = clamp(Number.isFinite(x) ? x : WORLD.width / 2, WORLD.left + margin, WORLD.right - margin);
    }

    _clampAimToCurrent() {
      if (this.currentLevel === null) return;
      this._setAimX(this.aimX);
    }

    _onKeyDown(event) {
      const key = event.key;
      const target = event.target;
      const interactive = Boolean(
        target && typeof target.closest === 'function' &&
        target.closest('button, a, input, textarea, select, [contenteditable="true"]')
      );

      if (key === 'Escape' && global.Boosters.isEraseMode()) {
        event.preventDefault();
        global.Boosters.cancelEraseMode();
        return;
      }

      if (this.state === 'gameover') {
        if (key === 'r' || key === 'R' || key === 'к' || key === 'К') {
          event.preventDefault();
          this.restart();
        }
        return;
      }

      if (interactive || this.state !== 'playing' || global.Boosters.isEraseMode()) return;

      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (this.currentLevel === null) return;
        event.preventDefault();
        this.keyAiming = true;
        this._setAimX(this.aimX + (key === 'ArrowLeft' ? -14 : 14));
        this._syncAimState();
        return;
      }

      if ((key === ' ' || key === 'Spacebar' || key === 'Enter') && !event.repeat) {
        if (this.currentLevel === null) return;
        event.preventDefault();
        this.keyDropHeld = true;
        this._syncAimState();
      }
    }

    _onKeyUp(event) {
      const key = event.key;
      if (key !== ' ' && key !== 'Spacebar' && key !== 'Enter') return;
      if (!this.keyDropHeld) return;

      event.preventDefault();
      this.keyDropHeld = false;
      this.keyAiming = false;

      if (this.state === 'playing' && this.currentLevel !== null && !global.Boosters.isEraseMode()) {
        this._dropCurrent();
      } else {
        this._syncAimState();
      }
    }

    /* ================================================================ */
    /*  Публичные методы для бустеров и UI                               */
    /* ================================================================ */

    handleTargetingChange() {
      this.cancelAim();
      this._syncOverlays();
    }

    _syncOverlays() {
      const targeting = Boolean(global.Boosters && global.Boosters.isEraseMode());
      const showHint = this.state === 'playing' && this.onboarding && !targeting;

      this.dom.gestureHint.classList.toggle('is-hidden', !showHint);
      this.dom.gestureHint.setAttribute('aria-hidden', String(!showHint));
      this.dom.modeBanner.hidden = !targeting || this.state !== 'playing';
    }

    showToast(message, duration = 1650) {
      const toast = this.dom.toast;
      if (!toast) return;

      // На экране «Игра окончена» тост показывается поверх оверлея (сверху
      // экрана), чтобы уведомление об ошибке рекламы было точно видно.
      const overOverlay = this.state === 'gameover' && !this.dom.overlay.hidden;
      toast.classList.toggle('is-overlay', overOverlay);
      toast.textContent = message;
      toast.classList.add('is-visible');

      global.clearTimeout(this._toastTimer);
      this._toastTimer = global.setTimeout(() => {
        this._toastTimer = 0;
        toast.classList.remove('is-visible', 'is-overlay');
      }, duration);
    }

    findFruitAt(x, y) {
      let nearest = null;
      let nearestDistance = Infinity;

      for (const body of this.fruits) {
        const dx = body.position.x - x;
        const dy = body.position.y - y;
        const hitRadius = body.circleRadius + 6;
        const distance = dx * dx + dy * dy;

        if (distance <= hitRadius * hitRadius && distance < nearestDistance) {
          nearest = body;
          nearestDistance = distance;
        }
      }

      return nearest;
    }

    removeFruit(body, { effect = 'erase' } = {}) {
      if (!body || !this.fruits.has(body)) return false;

      const data = LEVELS[body.game.level];
      const { x, y } = body.position;
      this._removeFruitBody(body);

      if (effect === 'erase') {
        this._spawnEraseBurst(x, y, data.radius, data.color);
        this._addCameraShake(0.16);
      }

      return true;
    }

    shakeGlass() {
      if (this.state !== 'playing') return;

      this._addCameraShake(0.8);

      for (const body of this.fruits) {
        const direction = Math.random() < 0.5 ? -1 : 1;
        Body.setVelocity(body, {
          x: body.velocity.x + direction * rand(1.8, 4.6) + rand(-1.2, 1.2),
          y: body.velocity.y - rand(2.8, 6.0),
        });
        Body.setAngularVelocity(body, body.angularVelocity + rand(-0.12, 0.12));
      }

      // Облачко «пыли» со дна стакана.
      for (let i = 0; i < 12; i += 1) {
        const life = rand(300, 560);
        this._addParticle({
          type: 'dot',
          x: rand(WORLD.left + 16, WORLD.right - 16),
          y: WORLD.floorY - 4,
          vx: rand(-50, 50),
          vy: rand(-140, -55),
          gravity: 240,
          drag: 0.97,
          life,
          maxLife: life,
          size: rand(1.4, 3.0),
          color: i % 2 === 0 ? '#73ecff' : '#b497ff',
        });
      }
    }

    /* ================================================================ */
    /*  Спавн, сброс, слияния                                            */
    /* ================================================================ */

    _createFruitBody(levelIndex, x, y, options = {}) {
      const data = LEVELS[levelIndex];
      const body = Bodies.polygon(x, y, CIRCLE_SIDES, data.radius, {
        label: 'fruit',
        circleRadius: data.radius,
        restitution: PHYSICS.restitution,
        friction: PHYSICS.friction,
        frictionStatic: PHYSICS.frictionStatic,
        frictionAir: PHYSICS.frictionAir,
        density: PHYSICS.density,
        slop: 0.02,
      });
      body.circleRadius = data.radius;

      body.game = {
        level: levelIndex,
        radius: data.radius,
        overLineMs: 0,
        mergeQueued: false,
        removed: false,
      };

      Composite.add(this.world, body);
      this.fruits.add(body);

      if (options.vx || options.vy) {
        Body.setVelocity(body, { x: options.vx || 0, y: options.vy || 0 });
      }
      if (options.angularVelocity) {
        Body.setAngularVelocity(body, options.angularVelocity);
      }

      return body;
    }

    _removeFruitBody(body) {
      if (!body) return;
      body.game.removed = true;
      body.game.mergeQueued = true;
      this.fruits.delete(body);
      Composite.remove(this.world, body);
    }

    _dropCurrent() {
      if (this.state !== 'playing' || this.currentLevel === null) return;

      const level = this.currentLevel;
      const data = LEVELS[level];
      const margin = data.radius + 1;
      const x = clamp(this.aimX, WORLD.left + margin, WORLD.right - margin);

      this.aimX = x;
      // Без случайного вращения при сбросе: шар падает туда, куда целились.
      this._createFruitBody(level, x, WORLD.dropY, { vy: 0.35 });

      this.currentLevel = null;
      this.aimPointerId = null;
      this.keyAiming = false;
      this.keyDropHeld = false;
      this.aiming = false;
      this.nextDropAt = this.clock + RULES.dropCooldownMs;
      this.onboarding = false;

      this._spawnDropSpark(x, WORLD.dropY + data.radius, data.color);
      this._playDropSound(level);
      this._syncAimState();
      this._syncOverlays();
      this._haptic('light');
    }

    _promoteNext() {
      if (this.currentLevel !== null) return;

      this.currentLevel = this.nextLevel;
      this.nextLevel = CFG.pickDropLevel();
      this._clampAimToCurrent();
      this._updateNextUI(true);
    }

    _onCollisionStart(event) {
      if (this.state !== 'playing') return;

      for (const pair of event.pairs) {
        this._queueMerge(pair.bodyA, pair.bodyB);
      }
    }

    _queueMerge(a, b) {
      if (!a || !b || a.label !== 'fruit' || b.label !== 'fruit') return;

      const ga = a.game;
      const gb = b.game;
      if (!ga || !gb || ga.mergeQueued || gb.mergeQueued) return;
      if (ga.level !== gb.level) return;
      if (!this.fruits.has(a) || !this.fruits.has(b)) return;

      ga.mergeQueued = true;
      gb.mergeQueued = true;
      this.pendingMerges.push([a, b]);
    }

    _processMerges() {
      if (this.pendingMerges.length === 0) return;

      const queue = this.pendingMerges.splice(0, this.pendingMerges.length);

      for (const [a, b] of queue) {
        const aAlive = this.fruits.has(a);
        const bAlive = this.fruits.has(b);

        if (!aAlive || !bAlive) {
          // Один из партнёров исчез (например, его удалили бустером) — снимаем блокировку.
          if (aAlive) a.game.mergeQueued = false;
          if (bAlive) b.game.mergeQueued = false;
          continue;
        }

        const level = a.game.level;
        const data = LEVELS[level];
        const mx = (a.position.x + b.position.x) / 2;
        const my = (a.position.y + b.position.y) / 2;
        const vx = (a.velocity.x + b.velocity.x) / 2;
        const vy = (a.velocity.y + b.velocity.y) / 2;
        const angular = (a.angularVelocity + b.angularVelocity) / 2;

        this._removeFruitBody(a);
        this._removeFruitBody(b);

        // Комбо считается по факту слияния: серия из 2+ слияний подряд
        // (каждое не позже 2 секунд после предыдущего) даёт бонусные очки.
        const combo = this._registerComboMerge();
        const points = Math.round(data.points * combo.multiplier);

        if (level < MAX_LEVEL) {
          const next = LEVELS[level + 1];
          const x = clamp(mx, WORLD.left + next.radius + 0.5, WORLD.right - next.radius - 0.5);
          const y = clamp(my, next.radius + 2, WORLD.floorY - next.radius - 0.5);

          this._createFruitBody(level + 1, x, y, {
            vx: vx * 0.55,
            vy: vy * 0.55 - 0.5,
            angularVelocity: angular * 0.5 + rand(-0.015, 0.015),
          });

          this._spawnMergeBurst(mx, my, data.color, next.color, level);
          this._playMergeSound(level + 1);
          this._addScore(points, mx, my - Math.min(data.radius, 26), data.color, {
            big: level >= 7,
            basePoints: data.points,
            combo,
          });
          this._addCameraShake(0.22 + level * 0.045);
          this._haptic(level >= 6 ? 'medium' : 'light');
        } else {
          // Два арбуза — «большой взрыв»: оба исчезают и приносят максимум очков.
          this._spawnMergeBurst(mx, my, data.color, '#ffe27a', level, true);
          this._spawnMegaBurst(mx, my);
          this._playMergeSound(MAX_LEVEL);
          this._addScore(points, mx, my - 36, '#ffe27a', {
            big: true,
            color: '#ffe27a',
            basePoints: data.points,
            combo,
          });
          this._addCameraShake(0.9);
          this._haptic('heavy');
        }
      }
    }

    /* ================================================================ */
    /*  Комбо                                                           */
    /* ================================================================ */

    /**
     * Регистрирует очередное слияние и возвращает множитель очков.
     *   1-е слияние           → ×1
     *   2-е подряд (≤ 2 сек)  → ×1.5, попап «COMBO x2!»
     *   3-е и далее подряд    → ×2,   попап «COMBO x3!» / «COMBO x4!»…
     */
    _registerComboMerge() {
      const now = this.clock;
      const withinWindow = this.comboCount > 0 && (now - this.lastMergeAt) <= COMBO_WINDOW_MS;

      this.comboCount = withinWindow ? this.comboCount + 1 : 1;
      this.lastMergeAt = now;

      let multiplier = 1;
      if (this.comboCount === 2) multiplier = 1.5;
      else if (this.comboCount >= 3) multiplier = 2;

      if (this.comboCount >= 2) {
        this._showComboPopup(this.comboCount, multiplier);
      }

      return { count: this.comboCount, multiplier };
    }

    _formatComboMultiplier(multiplier) {
      return multiplier === 1.5 ? '1.5' : String(multiplier);
    }

    _showComboPopup(count, multiplier) {
      const pop = this.dom.comboPop;
      if (!pop) return;

      this.dom.comboPopTitle.textContent = `COMBO x${count}!`;
      this.dom.comboPopBonus.textContent = `Бонус ×${this._formatComboMultiplier(multiplier)}`;

      // Перезапускаем CSS-анимацию, даже если комбо пришло сразу за комбо.
      pop.classList.remove('is-visible');
      void pop.offsetWidth;
      pop.classList.add('is-visible');

      global.clearTimeout(this._comboPopTimer);
      this._comboPopTimer = global.setTimeout(() => {
        pop.classList.remove('is-visible');
        this._comboPopTimer = 0;
      }, COMBO_POPUP_MS);
    }

    _resetCombo() {
      this.comboCount = 0;
      this.lastMergeAt = -Infinity;
      if (this._comboPopTimer) {
        global.clearTimeout(this._comboPopTimer);
        this._comboPopTimer = 0;
      }
      if (this.dom.comboPop) this.dom.comboPop.classList.remove('is-visible');
    }

    /** Сбрасывает серию, если с прошлого слияния прошло больше 2 секунд. */
    _updateComboWindow() {
      if (this.comboCount > 0 && this.clock - this.lastMergeAt > COMBO_WINDOW_MS) {
        this.comboCount = 0;
        this.lastMergeAt = -Infinity;
      }
    }

    _updateLoseState(stepMs) {
      let maxOverMs = 0;

      for (const body of this.fruits) {
        const g = body.game;
        if (body.position.y - body.circleRadius < WORLD.loseLineY) {
          g.overLineMs += stepMs;
        } else {
          g.overLineMs = 0;
        }
        if (g.overLineMs > maxOverMs) maxOverMs = g.overLineMs;
      }

      this.dangerTarget = clamp(maxOverMs / RULES.loseDelayMs, 0, 1);

      if (maxOverMs >= RULES.loseDelayMs) {
        this._endGame();
      }
    }

    /* ================================================================ */
    /*  Интерфейс и очки                                                 */
    /* ================================================================ */

    _updateScoreUI(animate) {
      const text = CFG.formatScore(this.score);
      const el = this.dom.score;
      el.textContent = text;
      el.classList.toggle('is-long', text.length > 5);

      if (animate && !this.reduceMotion && typeof el.animate === 'function') {
        if (this._scoreAnimation) this._scoreAnimation.cancel();
        this._scoreAnimation = el.animate(
          [
            { transform: 'scale(1)' },
            { transform: 'scale(1.16)' },
            { transform: 'scale(1)' },
          ],
          { duration: 290, easing: 'cubic-bezier(0.2, 0.85, 0.25, 1)' }
        );
      }
    }

    _updateBestUI() {
      this.dom.best.textContent = CFG.formatScore(this.best);
    }

    _updateNextUI(animate) {
      const level = LEVELS[this.nextLevel];
      const emoji = this.dom.nextEmoji;

      emoji.textContent = level.emoji;
      this.dom.nextChip.style.setProperty('--next-color', level.color);
      this.dom.nextChip.setAttribute('aria-label', `Следующий объект: ${level.name}`);

      if (animate && !this.reduceMotion && typeof emoji.animate === 'function') {
        emoji.animate(
          [
            { transform: 'scale(0.45) rotate(-16deg)', opacity: 0.2 },
            { transform: 'scale(1.14) rotate(4deg)', opacity: 1, offset: 0.65 },
            { transform: 'scale(1) rotate(0deg)', opacity: 1 },
          ],
          { duration: 360, easing: 'cubic-bezier(0.2, 0.8, 0.25, 1)' }
        );
      }
    }

    _addScore(points, x, y, accent, options = {}) {
      if (!points) return;

      this.score += points;
      this._updateScoreUI(true);
      this._spawnScorePopup(points, x, y, accent, Boolean(options.big), options.color);

      if (this.score > this.best) {
        this.best = this.score;
        this._saveBest();
        this._updateBestUI();
      }
    }

    /* ================================================================ */
    /*  Игровой цикл                                                     */
    /* ================================================================ */

    _loop(timestamp) {
      global.requestAnimationFrame(this._loop);

      if (!this.lastFrameTime) this.lastFrameTime = timestamp;
      let dt = timestamp - this.lastFrameTime;
      this.lastFrameTime = timestamp;

      if (!Number.isFinite(dt) || dt < 0) dt = 0;
      if (dt > 50) dt = 50;

      if (this.state === 'playing') {
        this.clock += dt;
        this._stepGame(dt);
      } else {
        this._updateEffects(dt);
      }

      this._render();
    }

    _stepGame(dt) {
      this._updateComboWindow();

      if (this.currentLevel === null && this.clock >= this.nextDropAt) {
        this._promoteNext();
      }

      // Фиксированный шаг физики — стабильная симуляция на 60/90/120 Гц.
      this.accumulator += dt;
      let steps = 0;

      while (this.accumulator >= STEP_MS && steps < MAX_STEPS_PER_FRAME) {
        this.accumulator -= STEP_MS;
        Engine.update(this.engine, STEP_MS);
        this._processMerges();
        this._updateLoseState(STEP_MS);
        steps += 1;

        if (this.state !== 'playing') {
          this.accumulator = 0;
          break;
        }
      }

      if (steps >= MAX_STEPS_PER_FRAME) this.accumulator = 0;

      this._updateEffects(dt);
    }

    _updateEffects(dt) {
      const seconds = dt / 1000;

      this.camera.time += dt;
      if (this.camera.trauma > 0) {
        this.camera.trauma = Math.max(0, this.camera.trauma - seconds * 1.9);
      }

      this.danger += (this.dangerTarget - this.danger) * Math.min(1, seconds * 9);

      const particles = this.particles;
      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const p = particles[i];
        p.life -= dt;

        if (p.life <= 0) {
          particles.splice(i, 1);
          continue;
        }

        if (p.type === 'ring') continue;

        p.x += p.vx * seconds;
        p.y += p.vy * seconds;

        if (p.gravity) p.vy += p.gravity * seconds;
        if (p.drag) {
          const damping = Math.pow(p.drag, seconds * 60);
          p.vx *= damping;
          p.vy *= damping;
        }
        if (p.rotationSpeed) {
          p.rotation = (p.rotation || 0) + p.rotationSpeed * seconds;
        }
      }
    }

    /* ================================================================ */
    /*  Частицы                                                          */
    /* ================================================================ */

    _addParticle(particle) {
      if (this.particles.length >= RULES.maxParticles) {
        this.particles.shift();
      }
      this.particles.push(particle);
      return particle;
    }

    _spawnMergeBurst(x, y, colorA, colorB, level, mega = false) {
      const count = Math.min(12 + level * 3 + (mega ? 12 : 0), 46);
      const palette = [colorA, colorB, '#ffffff'];

      for (let i = 0; i < count; i += 1) {
        const angle = Math.random() * TAU;
        const speed = rand(70, 210 + level * 18 + (mega ? 80 : 0));
        const life = rand(430, 880);
        const roll = Math.random();
        const color = roll < 0.42 ? palette[0] : roll < 0.76 ? palette[1] : palette[2];

        this._addParticle({
          type: Math.random() < 0.36 ? 'spark' : 'dot',
          x: x + Math.cos(angle) * rand(2, 10),
          y: y + Math.sin(angle) * rand(2, 10),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - rand(25, 95),
          gravity: 360,
          drag: 0.985,
          life,
          maxLife: life,
          size: rand(1.6, 4.0) + Math.min(level * 0.16, 2.2),
          color,
          rotation: Math.random() * TAU,
          rotationSpeed: rand(-7, 7),
        });
      }

      this._addParticle({
        type: 'ring',
        x,
        y,
        vx: 0,
        vy: 0,
        gravity: 0,
        drag: 0,
        life: 430,
        maxLife: 430,
        size: 0,
        color: colorB,
        r0: 18 + level * 2,
        grow: 46 + level * 4.5,
        width: 3.4,
      });

      if (level >= 5 || mega) {
        this._addParticle({
          type: 'ring',
          x,
          y,
          vx: 0,
          vy: 0,
          gravity: 0,
          drag: 0,
          life: 650,
          maxLife: 650,
          size: 0,
          color: '#ffffff',
          r0: 8,
          grow: 74 + level * 6,
          width: 2.1,
        });
      }
    }

    _spawnMegaBurst(x, y) {
      const colors = ['#ffe27a', '#7df4ff', '#ff8fe6', '#ffffff', '#9dffbe'];

      for (let i = 0; i < 28; i += 1) {
        const angle = Math.random() * TAU;
        const speed = rand(120, 360);
        const life = rand(560, 1050);

        this._addParticle({
          type: 'spark',
          x: x + Math.cos(angle) * rand(0, 14),
          y: y + Math.sin(angle) * rand(0, 14),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - rand(40, 120),
          gravity: 300,
          drag: 0.986,
          life,
          maxLife: life,
          size: rand(2.2, 5.0),
          color: colors[i % colors.length],
          rotation: Math.random() * TAU,
          rotationSpeed: rand(-9, 9),
        });
      }

      this._addParticle({
        type: 'ring',
        x,
        y,
        vx: 0,
        vy: 0,
        gravity: 0,
        drag: 0,
        life: 820,
        maxLife: 820,
        size: 0,
        color: '#ffe27a',
        r0: 28,
        grow: 150,
        width: 4,
      });
    }

    _spawnScorePopup(points, x, y, accent, big, colorOverride) {
      const life = 950;
      this._addParticle({
        type: 'text',
        text: `+${CFG.formatScore(points)}`,
        x: clamp(x, WORLD.left + 34, WORLD.right - 34),
        y: clamp(y, WORLD.jarTop + 26, WORLD.floorY - 22),
        vx: rand(-8, 8),
        vy: -45,
        gravity: 0,
        drag: 0.95,
        life,
        maxLife: life,
        size: big ? 21 : 15,
        color: colorOverride || (big ? '#ffe27a' : '#ffffff'),
        accent,
      });
    }

    _spawnDropSpark(x, y, color) {
      for (let i = 0; i < 5; i += 1) {
        const life = rand(220, 420);
        this._addParticle({
          type: 'dot',
          x: x + rand(-10, 10),
          y: y - rand(0, 4),
          vx: rand(-34, 34),
          vy: rand(-18, -65),
          gravity: 160,
          drag: 0.98,
          life,
          maxLife: life,
          size: rand(1.2, 2.4),
          color,
        });
      }

      this._addParticle({
        type: 'ring',
        x,
        y,
        vx: 0,
        vy: 0,
        gravity: 0,
        drag: 0,
        life: 300,
        maxLife: 300,
        size: 0,
        color,
        r0: 5,
        grow: 30,
        width: 2,
      });
    }

    _spawnEraseBurst(x, y, radius, color) {
      const palette = ['#c7f8ff', '#ffffff', color, '#b497ff'];

      for (let i = 0; i < 22; i += 1) {
        const angle = Math.random() * TAU;
        const speed = rand(70, 230);
        const life = rand(380, 760);

        this._addParticle({
          type: Math.random() < 0.5 ? 'spark' : 'dot',
          x: x + Math.cos(angle) * rand(0, radius * 0.75),
          y: y + Math.sin(angle) * rand(0, radius * 0.75),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - rand(10, 60),
          gravity: 190,
          drag: 0.982,
          life,
          maxLife: life,
          size: rand(1.8, 4.0),
          color: palette[i % palette.length],
          rotation: Math.random() * TAU,
          rotationSpeed: rand(-8, 8),
        });
      }

      this._addParticle({
        type: 'ring',
        x,
        y,
        vx: 0,
        vy: 0,
        gravity: 0,
        drag: 0,
        life: 460,
        maxLife: 460,
        size: 0,
        color: '#7deaff',
        r0: radius * 0.5,
        grow: radius * 1.7 + 28,
        width: 3.2,
      });
    }

    _addCameraShake(amount) {
      if (this.reduceMotion) return;
      this.camera.trauma = clamp(this.camera.trauma + amount, 0, 1);
    }

    /* ================================================================ */
    /*  Отрисовка                                                        */
    /* ================================================================ */

    _render() {
      const ctx = this.ctx;
      const canvas = this.dom.canvas;
      const { scale, offsetX, offsetY, dpr } = this.view;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (scale <= 0) return;

      let shakeX = 0;
      let shakeY = 0;
      if (!this.reduceMotion && this.camera.trauma > 0) {
        const amp = this.camera.trauma * this.camera.trauma * 12;
        shakeX = Math.sin(this.camera.time * 0.071) * amp;
        shakeY = Math.cos(this.camera.time * 0.093) * amp * 0.8;
      }

      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offsetX, dpr * offsetY);
      ctx.translate(shakeX, shakeY);

      this._drawJarBack(ctx);

      // Линия прицеливания лежит под подписью линии проигрыша, чтобы текст
      // всегда оставался читаемым, и над фоном стакана.
      if (this.aiming && this.currentLevel !== null) {
        this._drawAim(ctx);
      }

      this._drawLoseLine(ctx);
      this._drawJarGlass(ctx);
      this._drawFruits(ctx);

      if (this.currentLevel !== null) {
        this._drawWaiting(ctx);
      } else if (this.state === 'playing') {
        this._drawCooldown(ctx);
      }

      this._drawParticles(ctx);
      this._updateVignette();
    }

    _drawJarBack(ctx) {
      const { left, right, jarTop, floorY, width } = WORLD;

      ctx.save();
      traceJarInterior(ctx);
      ctx.clip();

      const bg = ctx.createLinearGradient(0, jarTop, 0, floorY);
      bg.addColorStop(0, 'rgba(10, 15, 42, 0.08)');
      bg.addColorStop(0.55, 'rgba(11, 16, 44, 0.34)');
      bg.addColorStop(1, 'rgba(17, 18, 60, 0.68)');
      ctx.fillStyle = bg;
      ctx.fillRect(left - 2, jarTop, right - left + 4, floorY - jarTop + 4);

      // Лабораторная сетка внутри стакана.
      ctx.beginPath();
      for (let x = left + 28; x < right; x += 28) {
        ctx.moveTo(x + 0.5, jarTop);
        ctx.lineTo(x + 0.5, floorY);
      }
      for (let y = jarTop + 24; y < floorY; y += 24) {
        ctx.moveTo(left, y + 0.5);
        ctx.lineTo(right, y + 0.5);
      }
      ctx.strokeStyle = 'rgba(132, 163, 255, 0.055)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Нижнее неоновое свечение.
      let glow = ctx.createRadialGradient(width / 2, floorY, 6, width / 2, floorY, 210);
      glow.addColorStop(0, 'rgba(74, 225, 255, 0.18)');
      glow.addColorStop(0.45, 'rgba(88, 108, 255, 0.08)');
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(left, jarTop, right - left, floorY - jarTop);

      glow = ctx.createRadialGradient(width / 2, floorY + 18, 4, width / 2, floorY + 18, 250);
      glow.addColorStop(0, 'rgba(255, 79, 216, 0.12)');
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(left, jarTop, right - left, floorY - jarTop);

      // Лёгкое затемнение у горлышка.
      const topFade = ctx.createLinearGradient(0, jarTop, 0, jarTop + 76);
      topFade.addColorStop(0, 'rgba(5, 6, 20, 0.38)');
      topFade.addColorStop(1, 'rgba(5, 6, 20, 0)');
      ctx.fillStyle = topFade;
      ctx.fillRect(left, jarTop, right - left, 80);

      // Блики на стекле.
      const leftShine = ctx.createLinearGradient(left, 0, left + 26, 0);
      leftShine.addColorStop(0, 'rgba(130, 235, 255, 0.10)');
      leftShine.addColorStop(1, 'rgba(130, 235, 255, 0)');
      ctx.fillStyle = leftShine;
      ctx.fillRect(left, jarTop, 26, floorY - jarTop);

      const rightShine = ctx.createLinearGradient(right, 0, right - 22, 0);
      rightShine.addColorStop(0, 'rgba(255, 100, 225, 0.08)');
      rightShine.addColorStop(1, 'rgba(255, 100, 225, 0)');
      ctx.fillStyle = rightShine;
      ctx.fillRect(right - 22, jarTop, 22, floorY - jarTop);

      ctx.restore();
    }

    _drawLoseLine(ctx) {
      const y = WORLD.loseLineY;
      const d = this.danger;
      const cx = WORLD.width / 2;

      ctx.save();

      if (d > 0.01) {
        ctx.save();
        traceJarInterior(ctx);
        ctx.clip();
        const band = ctx.createLinearGradient(0, WORLD.jarTop, 0, y);
        band.addColorStop(0, `rgba(255, 48, 96, ${0.26 * d})`);
        band.addColorStop(1, `rgba(255, 48, 96, ${0.03 * d})`);
        ctx.fillStyle = band;
        ctx.fillRect(WORLD.left, WORLD.jarTop, WORLD.right - WORLD.left, y - WORLD.jarTop);
        ctx.restore();
      }

      const color = `rgba(255, ${Math.round(130 - 46 * d)}, ${Math.round(164 - 38 * d)}, ${0.42 + 0.56 * d})`;
      ctx.font = `800 9.5px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const label = 'ЛИНИЯ ПРОИГРЫША';
      const labelWidth = ctx.measureText(label).width;
      const halfGap = labelWidth / 2 + 13;

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([4, 6]);
      ctx.lineDashOffset = -(this.clock / 45) % 10;
      ctx.shadowColor = d > 0.02 ? 'rgba(255, 62, 104, 0.95)' : 'transparent';
      ctx.shadowBlur = d * 14;

      ctx.beginPath();
      ctx.moveTo(WORLD.left + 10, y);
      ctx.lineTo(cx - halfGap, y);
      ctx.moveTo(cx + halfGap, y);
      ctx.lineTo(WORLD.right - 10, y);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.shadowBlur = 0;

      // Тёмная плашка под подписью: не даёт линии прицеливания перекрыть текст.
      const pillWidth = labelWidth + 16;
      const pillHeight = 19;
      traceRoundRect(ctx, cx - pillWidth / 2, y - pillHeight / 2, pillWidth, pillHeight, 9.5);
      ctx.fillStyle = `rgba(8, 10, 29, ${0.78 + 0.1 * d})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 130, 160, ${0.12 + 0.3 * d})`;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.fillText(label, cx, y + 0.5);

      ctx.restore();
    }

    _drawJarGlass(ctx) {
      const gx = WORLD.left - 2;
      const gx2 = WORLD.right + 2;
      const gTop = WORLD.jarTop;
      const gxGlow = '#3fe8ff';

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const gradient = ctx.createLinearGradient(gx, 0, gx2, 0);
      gradient.addColorStop(0, gxGlow);
      gradient.addColorStop(0.48, '#7d7cff');
      gradient.addColorStop(1, '#ff4fd8');

      // Широкое мягкое свечение стенок.
      ctx.save();
      ctx.strokeStyle = gradient;
      ctx.globalAlpha = 0.52;
      ctx.lineWidth = 10;
      ctx.shadowColor = 'rgba(94, 124, 255, 0.95)';
      ctx.shadowBlur = 24;
      traceJarGlass(ctx);
      ctx.stroke();
      ctx.restore();

      // Основная неоновая трубка и её яркое ядро.
      ctx.strokeStyle = gradient;
      ctx.lineWidth = 4.4;
      traceJarGlass(ctx);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.70)';
      ctx.lineWidth = 1.25;
      traceJarGlass(ctx);
      ctx.stroke();

      // Верхние уголки-кромки.
      ctx.strokeStyle = gradient;
      ctx.lineWidth = 4;
      ctx.shadowColor = 'rgba(90, 210, 255, 0.8)';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.moveTo(gx - 9, gTop);
      ctx.lineTo(gx + 8, gTop);
      ctx.moveTo(gx2 - 8, gTop);
      ctx.lineTo(gx2 + 9, gTop);
      ctx.stroke();

      ctx.restore();
    }

    _computeLandingY(x, radius) {
      let landing = WORLD.floorY - radius;

      for (const body of this.fruits) {
        const dx = body.position.x - x;
        const sum = radius + body.circleRadius;
        if (Math.abs(dx) >= sum) continue;

        const contactY = body.position.y - Math.sqrt(Math.max(0, sum * sum - dx * dx));
        if (contactY > WORLD.dropY && contactY < landing) {
          landing = contactY;
        }
      }

      return landing;
    }

    _drawAim(ctx) {
      if (!this.aiming || this.currentLevel === null) return;

      const data = LEVELS[this.currentLevel];
      const r = data.radius;
      const x = this.aimX;
      const landingY = this._computeLandingY(x, r);
      const startY = WORLD.dropY + r + 11;
      const lineEndY = landingY - r - 5;

      ctx.save();

      // Призрачный контур в предполагаемой точке падения.
      ctx.globalAlpha = 0.28;
      ctx.strokeStyle = data.color;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.arc(x, landingY, r, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.globalAlpha = 0.92;
      ctx.fillStyle = data.color;
      ctx.shadowColor = data.color;
      ctx.shadowBlur = 9;
      ctx.beginPath();
      ctx.arc(x, landingY, 2.4, 0, TAU);
      ctx.fill();
      ctx.shadowBlur = 0;

      if (lineEndY > startY + 4) {
        const lineGradient = ctx.createLinearGradient(0, startY, 0, lineEndY);
        lineGradient.addColorStop(0, mixHex(data.color, '#ffffff', 0.25));
        lineGradient.addColorStop(0.6, data.color);
        lineGradient.addColorStop(1, '#89f5ff');

        ctx.globalAlpha = 1;
        ctx.strokeStyle = lineGradient;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.setLineDash([8, 8]);
        ctx.lineDashOffset = -(this.clock / 36) % 16;
        ctx.shadowColor = data.color;
        ctx.shadowBlur = 9;

        ctx.beginPath();
        ctx.moveTo(x, startY);
        ctx.lineTo(x, lineEndY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Наконечник стрелки.
        ctx.fillStyle = '#9bf7ff';
        ctx.beginPath();
        ctx.moveTo(x, lineEndY + 2);
        ctx.lineTo(x - 5, lineEndY - 7);
        ctx.lineTo(x + 5, lineEndY - 7);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();
    }

    _drawFruits(ctx) {
      const bodies = Array.from(this.fruits);
      bodies.sort((a, b) => a.circleRadius - b.circleRadius);

      for (const body of bodies) {
        this._drawOrb(ctx, body.position.x, body.position.y, body.game.level, body.angle);
      }
    }

    _drawOrb(ctx, x, y, level, angle = 0) {
      const data = LEVELS[level];
      const r = data.radius;

      ctx.save();

      // Неоновое свечение вокруг шара.
      ctx.save();
      ctx.shadowColor = data.color;
      ctx.shadowBlur = r * 0.7;
      ctx.fillStyle = data.color;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.8, 0, TAU);
      ctx.fill();
      ctx.restore();

      // Объёмный градиент тела.
      const fill = ctx.createRadialGradient(x - r * 0.36, y - r * 0.42, r * 0.08, x, y, r * 1.04);
      fill.addColorStop(0, mixHex(data.color, '#ffffff', 0.58));
      fill.addColorStop(0.42, data.color);
      fill.addColorStop(1, mixHex(data.color, '#110d2b', 0.62));
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();

      // Свет сверху и тень снизу.
      const shade = ctx.createLinearGradient(0, y - r, 0, y + r);
      shade.addColorStop(0, 'rgba(255, 255, 255, 0.20)');
      shade.addColorStop(0.42, 'rgba(255, 255, 255, 0)');
      shade.addColorStop(1, 'rgba(5, 5, 22, 0.36)');
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();

      // Светлая окантовка.
      const rimWidth = Math.max(1.5, r * 0.055);
      ctx.lineWidth = rimWidth;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.68)';
      ctx.beginPath();
      ctx.arc(x, y, r - rimWidth * 0.5, 0, TAU);
      ctx.stroke();

      // Эмодзи вращается вместе с шаром.
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle || 0);
      const fontSize = r * 1.3;
      ctx.font = `${fontSize}px ${EMOJI_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(6, 6, 24, 0.45)';
      ctx.shadowBlur = r * 0.08;
      ctx.shadowOffsetY = r * 0.045;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(data.emoji, 0, fontSize * 0.035);
      ctx.restore();

      // Глянцевый блик.
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.58)';
      ctx.lineWidth = Math.max(1.5, r * 0.075);
      ctx.beginPath();
      ctx.arc(x, y, r * 0.77, Math.PI * 1.08, Math.PI * 1.42);
      ctx.stroke();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
      ctx.beginPath();
      ctx.arc(x - r * 0.5, y - r * 0.48, Math.max(1.2, r * 0.07), 0, TAU);
      ctx.fill();

      ctx.restore();
    }

    _drawWaiting(ctx) {
      if (this.currentLevel === null) return;

      const data = LEVELS[this.currentLevel];
      const bob = this.aiming ? 0 : Math.sin(this.clock / 360) * 2.2;
      const x = this.aimX;
      const y = WORLD.dropY + bob;
      const pulse = 0.5 + 0.5 * Math.sin(this.clock / 260);

      ctx.save();
      ctx.strokeStyle = rgba(data.color, this.aiming ? 0.72 : 0.36 + 0.16 * pulse);
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 6]);
      ctx.lineDashOffset = -(this.clock / 55) % 9;
      ctx.beginPath();
      ctx.arc(x, y, data.radius + 7 + pulse * 1.6, 0, TAU);
      ctx.stroke();
      ctx.restore();

      this._drawOrb(ctx, x, y, this.currentLevel, 0);
    }

    _drawCooldown(ctx) {
      const data = LEVELS[this.nextLevel];
      const cx = WORLD.width / 2;
      const cy = WORLD.dropY;

      for (let i = 0; i < 3; i += 1) {
        const wave = 0.5 + 0.5 * Math.sin(this.clock / 140 - i * 0.85);
        const alpha = 0.22 + 0.78 * Math.pow(wave, 2);
        ctx.fillStyle = rgba(data.color, alpha);
        ctx.beginPath();
        ctx.arc(cx + (i - 1) * 14, cy, 3.2, 0, TAU);
        ctx.fill();
      }
    }

    _drawParticles(ctx) {
      const list = this.particles;
      if (list.length === 0) return;

      ctx.save();

      // Светящиеся искры и кольца — в аддитивном режиме.
      ctx.globalCompositeOperation = 'lighter';

      for (const p of list) {
        if (p.type === 'text') continue;

        const t = clamp(p.life / p.maxLife, 0, 1);

        if (p.type === 'ring') {
          const progress = 1 - t;
          const radius = p.r0 + progress * p.grow;
          ctx.globalAlpha = Math.pow(t, 1.6) * 0.85;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = Math.max(0.5, p.width * t);
          ctx.beginPath();
          ctx.arc(p.x, p.y, radius, 0, TAU);
          ctx.stroke();
          continue;
        }

        const alpha = Math.min(1, t * 1.6);
        const size = p.size * (0.45 + 0.55 * t);

        ctx.globalAlpha = alpha * 0.22;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, size * 2.4, 0, TAU);
        ctx.fill();

        ctx.globalAlpha = alpha;
        if (p.type === 'spark') {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rotation || 0);
          ctx.beginPath();
          ctx.moveTo(0, -size * 1.6);
          ctx.lineTo(size * 0.55, 0);
          ctx.lineTo(0, size * 1.6);
          ctx.lineTo(-size * 0.55, 0);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, size, 0, TAU);
          ctx.fill();
        }
      }

      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      // Всплывающие «+очки».
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const p of list) {
        if (p.type !== 'text') continue;

        const t = clamp(p.life / p.maxLife, 0, 1);
        const scale = 0.9 + 0.2 * t;

        ctx.save();
        ctx.globalAlpha = Math.min(1, t * 2.2);
        ctx.translate(p.x, p.y);
        ctx.scale(scale, scale);
        ctx.font = `800 ${p.size}px ${UI_FONT}`;
        ctx.lineJoin = 'round';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(6, 8, 24, 0.72)';
        ctx.strokeText(p.text, 0, 0);
        ctx.shadowColor = p.accent || p.color;
        ctx.shadowBlur = 12;
        ctx.fillStyle = p.color;
        ctx.fillText(p.text, 0, 0);
        ctx.restore();
      }

      ctx.restore();
    }

    _updateVignette() {
      const opacity = this.danger > 0.01
        ? Number((this.danger * (0.82 + 0.18 * Math.sin(this.clock / 130)) * 0.85).toFixed(3))
        : 0;

      if (opacity !== this._vignetteOpacity) {
        this._vignetteOpacity = opacity;
        this.dom.dangerVignette.style.opacity = String(opacity);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Запуск                                                             */
  /* ------------------------------------------------------------------ */

  function showFatalError(message) {
    const el = document.getElementById('fatalError');
    if (!el) return;
    const text = el.querySelector('[data-fatal-text]');
    if (text) text.textContent = message;
    el.hidden = false;
  }

  function boot() {
    if (!global.Matter) {
      showFatalError('Не удалось загрузить движок Matter.js. Проверь подключение к интернету и обнови страницу.');
      return;
    }

    try {
      global.mergeMaster = new MergeGame();
    } catch (error) {
      console.error('[Merge Master]', error);
      showFatalError('Не удалось запустить игру. Обнови страницу или открой её в современном браузере.');
    }
  }

  global.MergeMaster = MergeGame;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})(window);
