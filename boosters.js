/**
 * boosters.js — два бустера: «Удалить» и «Встряхнуть».
 *
 * За партию у игрока по 1 бесплатному заряду каждого бустера. Когда заряд
 * заканчивается, на кнопке появляется значок рекламы: клик запускает
 * showRewardedAd() из ads.js и при успешном просмотре добавляет +1 заряд.
 *
 * Модуль не лезет во внутренности физики: он вызывает публичные методы игры
 * (findFruitAt, removeFruit, shakeGlass, showToast, cancelAim).
 */
(function (global) {
  'use strict';

  const INITIAL_CHARGES = Object.freeze({
    erase: 1,
    shake: 1,
  });

  const HINTS = Object.freeze({
    erase: 'выбери объект',
    shake: 'встряхни стакан',
    ad: 'реклама · +1 заряд',
    loading: 'загружаем…',
  });

  const AD_REWARD_TOASTS = Object.freeze({
    erase: '+1 заряд бустера «Удалить»',
    shake: '+1 заряд бустера «Встряхнуть»',
  });

  const Boosters = {
    game: null,
    els: null,
    charges: { erase: 0, shake: 0 },
    targeting: false,
    adPending: null, // 'erase' | 'shake' | null — идёт показ рекламы
    round: 0,

    init(game) {
      this.game = game;

      const eraseBtn = document.getElementById('boosterErase');
      const shakeBtn = document.getElementById('boosterShake');

      this.els = {
        eraseBtn,
        shakeBtn,
        eraseBadge: document.getElementById('boosterEraseCount'),
        shakeBadge: document.getElementById('boosterShakeCount'),
        eraseCount: eraseBtn ? eraseBtn.querySelector('.booster__count') : null,
        shakeCount: shakeBtn ? shakeBtn.querySelector('.booster__count') : null,
        eraseHint: eraseBtn ? eraseBtn.querySelector('.booster__hint') : null,
        shakeHint: shakeBtn ? shakeBtn.querySelector('.booster__hint') : null,
        stage: document.getElementById('stage'),
      };

      if (!eraseBtn || !shakeBtn) return this;

      eraseBtn.addEventListener('click', () => this.toggleEraseMode());
      shakeBtn.addEventListener('click', () => this.shake());

      this.reset();
      return this;
    },

    /** Сброс к началу нового раунда: по 1 бесплатному заряду. */
    reset() {
      this.round += 1;
      this.adPending = null;
      this.charges.erase = INITIAL_CHARGES.erase;
      this.charges.shake = INITIAL_CHARGES.shake;
      this._setTargeting(false);
      this.refresh();
    },

    /** Обновляет подписи, счётчики, значки рекламы и доступность кнопок. */
    refresh() {
      if (!this.els) return;

      const busy = !this.game || this.game.state !== 'playing';
      const loading = Boolean(this.adPending);
      const {
        eraseBtn, shakeBtn,
        eraseBadge, shakeBadge,
        eraseCount, shakeCount,
        eraseHint, shakeHint,
      } = this.els;

      const eraseNeedsAd = this.charges.erase <= 0;
      const shakeNeedsAd = this.charges.shake <= 0;

      eraseCount.textContent = String(this.charges.erase);
      shakeCount.textContent = String(this.charges.shake);

      eraseBadge.setAttribute(
        'aria-label',
        eraseNeedsAd ? 'Заряды закончились. Посмотреть рекламу за заряд' : `Осталось зарядов: ${this.charges.erase}`
      );
      shakeBadge.setAttribute(
        'aria-label',
        shakeNeedsAd ? 'Заряды закончились. Посмотреть рекламу за заряд' : `Осталось зарядов: ${this.charges.shake}`
      );

      // При нуле зарядов кнопка остаётся активной: она запускает рекламу.
      eraseBtn.disabled = busy || loading;
      shakeBtn.disabled = busy || loading;

      eraseBtn.classList.toggle('is-ad', eraseNeedsAd);
      shakeBtn.classList.toggle('is-ad', shakeNeedsAd);
      eraseBtn.classList.toggle('is-loading', this.adPending === 'erase');
      shakeBtn.classList.toggle('is-loading', this.adPending === 'shake');

      eraseBtn.classList.toggle('is-active', this.targeting);
      eraseBtn.setAttribute('aria-pressed', String(this.targeting));

      eraseHint.textContent = this.adPending === 'erase'
        ? HINTS.loading
        : eraseNeedsAd ? HINTS.ad : HINTS.erase;
      shakeHint.textContent = this.adPending === 'shake'
        ? HINTS.loading
        : shakeNeedsAd ? HINTS.ad : HINTS.shake;

      eraseBtn.title = eraseNeedsAd ? 'Посмотреть рекламу и получить +1 заряд' : '';
      shakeBtn.title = shakeNeedsAd ? 'Посмотреть рекламу и получить +1 заряд' : '';
    },

    isEraseMode() {
      return this.targeting;
    },

    /* ------------------------------------------------------------------ */
    /*  Бустер 1. Удалить выбранный объект                                 */
    /* ------------------------------------------------------------------ */

    toggleEraseMode() {
      if (!this.game || this.game.state !== 'playing' || this.adPending) return;

      if (this.charges.erase <= 0) {
        this._watchAdFor('erase');
        return;
      }

      this._setTargeting(!this.targeting);
    },

    /** Отменяет режим выбора объекта (например, по Escape). */
    cancelEraseMode() {
      if (this.targeting) this._setTargeting(false);
    },

    /** Вызывается из game.js при касании/клике по полю в режиме удаления. */
    handleFieldPress(x, y) {
      if (!this.targeting) return false;

      if (!this.game || this.game.state !== 'playing' || this.charges.erase <= 0) {
        this._setTargeting(false);
        return true;
      }

      const fruit = this.game.findFruitAt(x, y);
      if (!fruit) {
        this.game.showToast('Мимо! Коснись объекта');
        return true;
      }

      const removed = this.game.removeFruit(fruit, { effect: 'erase' });
      if (removed) {
        this.charges.erase -= 1;
        this._setTargeting(false);
        this.game.showToast(
          this.charges.erase > 0
            ? 'Объект удалён'
            : 'Объект удалён! Для нового заряда посмотри рекламу'
        );
      }

      return true;
    },

    /* ------------------------------------------------------------------ */
    /*  Бустер 2. Встряхнуть стакан                                        */
    /* ------------------------------------------------------------------ */

    shake() {
      if (!this.game || this.game.state !== 'playing' || this.adPending) return;

      if (this.targeting) this._setTargeting(false);

      if (this.charges.shake <= 0) {
        this._watchAdFor('shake');
        return;
      }

      this.charges.shake -= 1;
      this.game.shakeGlass();
      this.refresh();
      this.game.showToast(
        this.charges.shake > 0
          ? 'Стакан встряхнут!'
          : 'Стакан встряхнут! Для нового заряда посмотри рекламу'
      );
    },

    /* ------------------------------------------------------------------ */
    /*  Реклама за заряд бустера                                           */
    /* ------------------------------------------------------------------ */

    _watchAdFor(kind) {
      if (this.adPending) return;

      if (typeof global.showRewardedAd !== 'function') {
        this.game.showToast('Не удалось загрузить рекламу', 2300);
        return;
      }

      const round = this.round;
      this.adPending = kind;
      this.refresh();

      let settled = false;

      const finish = (rewarded) => {
        if (settled) return;
        settled = true;

        // Пока крутилась реклама, игрок мог начать новый раунд — не выдаём
        // заряд в чужую партию.
        if (round !== this.round) return;

        this.adPending = null;

        if (rewarded) {
          this.charges[kind] += 1;
        }

        this.refresh();

        if (rewarded && this.game) {
          this.game.showToast(AD_REWARD_TOASTS[kind]);
        }
      };

      let request;
      try {
        // Вызываем showRewardedAd синхронно из обработчика клика, чтобы
        // сохранить пользовательский жест для рекламного SDK.
        request = global.showRewardedAd(() => finish(true));
      } catch (error) {
        console.warn('[Boosters] Не удалось запустить рекламу:', error);
        this.game.showToast('Не удалось загрузить рекламу', 2300);
        finish(false);
        return;
      }

      if (request && typeof request.then === 'function') {
        request.then(
          (rewarded) => { if (!rewarded) finish(false); },
          () => finish(false)
        );
      }
    },

    /* ------------------------------------------------------------------ */
    /*  Служебное                                                          */
    /* ------------------------------------------------------------------ */

    /** Игра сообщает, что раунд окончен: снимаем режим прицеливания. */
    onGameOver() {
      this._setTargeting(false);
      this.refresh();
    },

    /** Игрок использовал «Вторую жизнь» — продолжаем с текущими зарядами. */
    onRevive() {
      this._setTargeting(false);
      this.refresh();
    },

    _setTargeting(active) {
      const next = Boolean(active);
      const changed = this.targeting !== next;
      this.targeting = next;

      if (!this.els) return;
      this.els.stage.classList.toggle('is-targeting', next);

      if (changed && this.game) {
        this.game.handleTargetingChange(next);
      }

      this.refresh();
    },
  };

  global.Boosters = Boosters;
})(window);
