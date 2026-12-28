/**
 * ads.js — обёртка над рекламным SDK AdsGram (rewarded video).
 *
 * Перед публикацией замените ADSGRAM_BLOCK_ID на ID рекламного блока
 * из личного кабинета AdsGram (https://adsgram.ai).
 *
 * showRewardedAd(onReward) возвращает Promise<boolean>:
 *   true  — ролик досмотрен, onReward() уже вызван;
 *   false — реклама не загрузилась / закрыта / SDK недоступен,
 *           пользователь увидел всплывающее уведомление.
 */
const ADSGRAM_BLOCK_ID = "YOUR_BLOCK_ID";

// AdsGram принимает только числовой ID (или 'int-123...'). Пока в константе
// стоит заглушка, init() не вызываем: иначе SDK показывает alert и бросает
// AdsgramError, ломая загрузку страницы. После замены ID выполняется ровно:
//   const AdController = window.Adsgram?.init({ blockId: ADSGRAM_BLOCK_ID });
const ADSGRAM_BLOCK_VALID = /^(int-)?\d+$/.test(ADSGRAM_BLOCK_ID);

function initAdsController() {
  if (!ADSGRAM_BLOCK_VALID) return null;
  try {
    return window.Adsgram?.init({ blockId: ADSGRAM_BLOCK_ID });
  } catch (error) {
    console.warn('[AdsGram] init():', error);
    return null;
  }
}

const AdController = initAdsController();

const AD_ERROR_MESSAGE = 'Не удалось загрузить рекламу';

/** Аккуратное всплывающее уведомление об ошибке рекламы. */
function notifyAdError() {
  if (window.mergeMaster && typeof window.mergeMaster.showToast === 'function') {
    window.mergeMaster.showToast(AD_ERROR_MESSAGE, 2300);
    return;
  }

  // Запасной вариант, если функция вызвана до старта игры.
  const toast = document.getElementById('toast');
  if (!toast) return;

  toast.textContent = AD_ERROR_MESSAGE;
  toast.classList.add('is-visible');
  window.clearTimeout(window.__adsErrorToastTimer);
  window.__adsErrorToastTimer = window.setTimeout(() => {
    toast.classList.remove('is-visible');
  }, 2300);
}

/**
 * Показывает rewarded-рекламу AdsGram.
 * Колбэк onReward вызывается только после успешного просмотра.
 */
function showRewardedAd(onReward) {
  const fail = () => {
    notifyAdError();
    return false;
  };

  if (!AdController || typeof AdController.show !== 'function') {
    return Promise.resolve(fail());
  }

  let request;
  try {
    request = AdController.show();
  } catch (error) {
    console.warn('[AdsGram] show() завершился ошибкой:', error);
    return Promise.resolve(fail());
  }

  if (!request || typeof request.then !== 'function') {
    return Promise.resolve(fail());
  }

  return request
    .then((result) => {
      // Некоторые версии SDK могут вернуть ошибку/пропуск через resolve.
      if (result && (result.done === false || result.error)) {
        const error = new Error('Реклама не была просмотрена до конца');
        error.adResult = result;
        throw error;
      }

      if (typeof onReward === 'function') onReward(result);
      return true;
    })
    .catch((error) => {
      console.warn('[AdsGram] Реклама не просмотрена:', error);
      return fail();
    });
}

/** Публичный фасад для отладки и интеграций. */
window.MergeAds = Object.freeze({
  blockId: ADSGRAM_BLOCK_ID,
  get controller() {
    return AdController;
  },
  showRewardedAd,
});
