// 入会案内・入会後ガイド: カテゴリー切り替え / やることリスト
(function () {
  const CATS = ['jy', 'jr', 'school', 'meseta'];
  const tabs = document.querySelectorAll('.nf-tab');
  let cat = new URLSearchParams(location.search).get('cat');
  if (!CATS.includes(cat)) cat = 'jy';

  const checks = document.querySelectorAll('.nf-check input');
  const keyOf = (box) => 'grande_guide_' + cat + '_' + box.dataset.key;
  const load = (key) => { try { return localStorage.getItem(key) === '1'; } catch (e) { return false; } };

  function apply() {
    tabs.forEach((t) => t.setAttribute('aria-pressed', String(t.dataset.cat === cat)));
    document.querySelectorAll('[data-for]').forEach((el) => {
      el.hidden = !el.dataset.for.split(' ').includes(cat);
    });
    document.querySelectorAll('a[data-cat-link]').forEach((a) => {
      a.href = a.dataset.catLink + '?cat=' + cat;
    });
    checks.forEach((box) => {
      box.checked = load(keyOf(box));
      box.closest('.nf-step').classList.toggle('done', box.checked);
    });
  }

  tabs.forEach((t) => t.addEventListener('click', () => {
    cat = t.dataset.cat;
    history.replaceState(null, '', '?cat=' + cat);
    apply();
  }));
  checks.forEach((box) => box.addEventListener('change', () => {
    try { localStorage.setItem(keyOf(box), box.checked ? '1' : '0'); } catch (e) { /* 保存できない端末では表示だけ */ }
    box.closest('.nf-step').classList.toggle('done', box.checked);
  }));
  apply();
})();
