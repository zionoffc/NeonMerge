/**
 * config.js — настройки игры «Merge Master».
 *
 * LEVELS — 10 уровней объектов. У каждого:
 *   radius — радиус в мировых пикселях;
 *   color  — неоновый цвет свечения и самого шара;
 *   emoji  — эмодзи внутри шара;
 *   points — очки, которые начисляются за слияние ДВУХ объектов этого уровня.
 */
(function (global) {
  'use strict';

  const LEVELS = Object.freeze([
    Object.freeze({ name: 'Вишня',     emoji: '🍒', radius: 16, color: '#ff4f7e', points: 2 }),
    Object.freeze({ name: 'Клубника',  emoji: '🍓', radius: 21, color: '#ff7b5f', points: 4 }),
    Object.freeze({ name: 'Виноград',  emoji: '🍇', radius: 27, color: '#a77bff', points: 8 }),
    Object.freeze({ name: 'Апельсин',  emoji: '🍊', radius: 34, color: '#ffb13d', points: 16 }),
    Object.freeze({ name: 'Яблоко',    emoji: '🍎', radius: 41, color: '#ff5068', points: 32 }),
    Object.freeze({ name: 'Груша',     emoji: '🍐', radius: 49, color: '#b8ed5b', points: 64 }),
    Object.freeze({ name: 'Персик',    emoji: '🍑', radius: 57, color: '#ff9a6b', points: 128 }),
    Object.freeze({ name: 'Ананас',    emoji: '🍍', radius: 66, color: '#ffd84a', points: 256 }),
    Object.freeze({ name: 'Дыня',      emoji: '🍈', radius: 76, color: '#57e6a3', points: 512 }),
    Object.freeze({ name: 'Арбуз',     emoji: '🍉', radius: 87, color: '#35d67d', points: 1024 }),
  ]);

  /** Геометрия игрового мира. Мир имеет фиксированные размеры и вписывается в экран. */
  const WORLD = Object.freeze({
    width: 420,
    height: 680,
    left: 14,        // внутренняя левая граница стакана
    right: 406,      // внутренняя правая граница стакана
    jarTop: 46,      // верх визуальных стенок
    floorY: 664,     // уровень дна
    dropY: 86,       // высота, с которой сбрасывается объект
    loseLineY: 142,  // линия проигрыша
    wallThickness: 80,
  });

  const RULES = Object.freeze({
    droppableLevels: Object.freeze([0, 1, 2, 3, 4]),
    dropWeights: Object.freeze([30, 27, 22, 14, 7]),
    dropCooldownMs: 560,
    loseDelayMs: 1700,
    maxParticles: 320,
  });

  const PHYSICS = Object.freeze({
    gravityY: 1.02,
    restitution: 0.1,
    friction: 0.32,
    frictionStatic: 0.5,
    frictionAir: 0.006,
    density: 0.001,
    wallRestitution: 0.02,
    wallFriction: 0.4,
  });

  const MAX_LEVEL = LEVELS.length - 1;
  const TOTAL_WEIGHT = RULES.droppableLevels.reduce(
    (sum, levelIndex, i) => sum + RULES.dropWeights[i],
    0
  );

  function getLevel(index) {
    return LEVELS[Math.max(0, Math.min(MAX_LEVEL, index))];
  }

  /** Случайный уровень для сброса с учётом весов (маленькие выпадают чаще). */
  function pickDropLevel(random = Math.random) {
    let roll = Math.min(Math.max(Number(random()) || 0, 0), 0.999999) * TOTAL_WEIGHT;

    for (let i = 0; i < RULES.droppableLevels.length; i += 1) {
      roll -= RULES.dropWeights[i];
      if (roll < 0) return RULES.droppableLevels[i];
    }

    return RULES.droppableLevels[0];
  }

  const scoreFormatter = new Intl.NumberFormat('ru-RU');

  function formatScore(value) {
    return scoreFormatter.format(Math.max(0, Math.round(Number(value) || 0)));
  }

  global.MERGE_CONFIG = Object.freeze({
    LEVELS,
    WORLD,
    RULES,
    PHYSICS,
    MAX_LEVEL,
    getLevel,
    pickDropLevel,
    formatScore,
  });
})(window);
