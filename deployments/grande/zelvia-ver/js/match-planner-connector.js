/**
 * AuroraConnector  –  standard-04（Firebase版）
 *
 * Firebase Realtime Database（最新版 Match Planner の保存先 /clubs/{clubId}/）から
 * データを取得し、index.html の各セクションへ反映する。
 * ※ 2026-07 に JSONBin から移行。描画ロジックは無変更
 *
 * ▼ 設定 (club-config.json)
 *   integration.firebaseUrl / firebaseClubId  … データ取得先
 *   matchCategories  … タブカテゴリ例: ["U-15","U-14","U-13"]
 *
 * ▼ 試合データ (json.record.matches[n]) の主要フィールド
 *   match.date            YYYY-MM-DD
 *   match.category        カテゴリ ("U-15" / "U-14" / "U-13" 等)
 *   match.competitionName 大会名
 *   match.opponent        対戦相手
 *   match.venue           会場
 *   match.time            キックオフ時刻
 *   match.result          試合結果オブジェクト (未確定時は null)
 *     .myScore / .oppScore  スコア
 *     .resultStr            "勝利" / "敗戦" / "引き分け"
 *     .hpData               HP掲載用カスタムテキスト
 *     .publish              false = 非公開
 *     .makeNews             false = ニュース生成しない
 *
 * ▼ ニュースデータ (json.record.news[n]) の主要フィールド
 *   news.date    YYYY-MM-DD
 *   news.title   タイトル
 *   news.body    本文 (任意)
 *   news.cat     カテゴリ (任意)
 */

const AuroraConnector = (function () {

  const state = {
    config: null,
    categories: [],
    activeCategory: '',
    allMatches: [],
    allSchedules: [],
    allNews: [],
    visibleNews: [],
    visibleResults: [],
  };

  // ── ユーティリティ ──────────────────────────────────────

  // カテゴリー表記ゆれ吸収（Match Planner="U15" / club-config.json="U-15" のようなハイフン有無の違いを無視して比較する）
  function normCat(s) {
    return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  // カテゴリーから年代の数字を取り出す（"U-15" / "U15" → 15）
  function catAge(s) {
    var m = String(s || '').match(/(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  }

  // 試合カテゴリーがどのタブに属するかを返す。
  // 例) タブが [U-15, U-12] の場合: U15/U14/U13 → U-15、U12/U11/U10/U9/U8 → U-12
  // （試合の年代以上で最も小さいタブに割り当てる）
  function tabForCategory(matchCat, tabs) {
    var age = catAge(matchCat);
    if (age == null) return null;
    var sorted = (tabs || [])
      .map(function (t) { return { tab: t, age: catAge(t) }; })
      .filter(function (t) { return t.age != null; })
      .sort(function (a, b) { return a.age - b.age; });
    for (var i = 0; i < sorted.length; i++) {
      if (age <= sorted[i].age) return sorted[i].tab;
    }
    return sorted.length ? sorted[sorted.length - 1].tab : null;
  }

  function get(obj, path) {
    return path.split('.').reduce(function (o, k) {
      return (o != null && o[k] !== undefined) ? o[k] : null;
    }, obj);
  }

  function escapeHTML(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toDate(s) {
    if (!s) return null;
    var d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  function formatDate(s) {
    if (!s) return '';
    return String(s).replace(/-/g, '/');
  }

  function dayLabel(dateStr) {
    var d = toDate(dateStr);
    if (!d) return '';
    return ['SUN','MON','TUE','WED','THU','FRI','SAT'][d.getDay()];
  }

  function resultClass(rs) {
    if (!rs) return 'badge-draw';
    if (/勝|win/i.test(rs)) return 'badge-win';
    if (/負|敗|lose|loss/i.test(rs)) return 'badge-lose';
    return 'badge-draw';
  }

  function resultLetter(rs) {
    if (!rs) return 'DRAW';
    if (/勝|win/i.test(rs)) return 'WIN';
    if (/負|敗|lose|loss/i.test(rs)) return 'LOSE';
    return 'DRAW';
  }

  function setHTML(id, html) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = html;
  }

  function setText(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  // ── データ取得 ──────────────────────────────────────────

  async function loadConfig() {
    var res = await fetch('config/club-config.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('club-config.json 読み込み失敗');
    return res.json();
  }

  // Firebase（最新版 Match Planner の保存先）から項目ごとに取得してキャッシュする。
  // クラブ全体を一括取得しないのは、非公開データ（食堂・注文など）をルールで閲覧不可にしても動くようにするため
  var clubNodePromises = {};
  function fetchClubNode(config, node) {
    if (!clubNodePromises[node]) {
      var fbUrl  = get(config, 'integration.firebaseUrl')
                || 'https://hp-1-d7bce-default-rtdb.asia-southeast1.firebasedatabase.app';
      var clubId = get(config, 'integration.firebaseClubId') || 'grande';
      clubNodePromises[node] = fetch(fbUrl + '/clubs/' + clubId + '/' + node + '.json').then(function (res) {
        if (!res.ok) throw new Error('Firebase 取得失敗 (' + res.status + ')');
        return res.json();
      });
    }
    return clubNodePromises[node];
  }

  async function fetchMatches(config) {
    var matches = await fetchClubNode(config, 'matches');
    return Array.isArray(matches) ? matches : [];
  }

  // スケジュール（告知はここから作られるが、試合管理側の matches とは別管理のレコード）
  async function fetchSchedules(config) {
    var schedules = await fetchClubNode(config, 'schedules');
    return Array.isArray(schedules) ? schedules : [];
  }

  async function fetchNews(config) {
    var items = await fetchClubNode(config, 'posts');
    return Array.isArray(items) ? items : [];
  }

  // ── タブ描画 ────────────────────────────────────────────

  function renderTabs() {
    var container = document.getElementById('tab-buttons');
    if (!container) return;
    container.innerHTML = state.categories.map(function (k) {
      var active = k === state.activeCategory;
      return '<button class="tab-btn' + (active ? ' tab-active' : '') + '" data-cat="' + escapeHTML(k) + '">' + escapeHTML(k) + '</button>';
    }).join('');
    container.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.activeCategory = this.dataset.cat;
        renderTabs();
        renderMatchSection();
      });
    });
  }

  // ── 試合セクション描画 ──────────────────────────────────

  function renderMatchSection() {
    var cat = state.activeCategory;
    var matches = state.allMatches.filter(function (m) {
      // category フィールドがない場合は全タブに表示する
      if (!m.category) return true;
      // U15/U14/U13 → U-15タブ、U12/U11/U10/U9/U8 → U-12タブ のように年代でグルーピング
      var tab = tabForCategory(m.category, state.categories);
      return tab ? normCat(tab) === normCat(cat) : true;
    });

    setText('active-cat', cat);

    // アクティブカテゴリの大会名: 直近の試合から取得
    var compName = '';
    if (matches.length > 0) {
      var latest = matches.slice().sort(function (a, b) {
        return (toDate(b.date) || 0) - (toDate(a.date) || 0);
      })[0];
      compName = latest.competitionName || latest.type || '';
    }
    setText('active-comp', compName);

    renderResults(matches);
  }

  // schedules は「試合告知」の元データで、試合管理側の matches とは別レコード。
  // まだ matches 化されていない告知済みの試合もネクストマッチに拾えるよう、両方をマージする。
  function scheduleToMatchShape(sc) {
    return {
      date: sc.date,
      time: sc.time || '',
      venue: sc.venue || '',
      competitionName: sc.competition || sc.type || '',
      opponent: sc.opponent || '',
      category: sc.category || '',
    };
  }

  // 表示用カテゴリー表記（"U12" → "U-12" に統一）
  function dispCat(c) {
    var m = String(c || '').match(/^U-?(\d+)$/i);
    return m ? 'U-' + m[1] : String(c || '');
  }


  // ── 対戦相手のロゴ（club-config.json の opponents.teams）／未登録なら頭文字エンブレム ──
  function normTeam(s) {
    s = String(s || '');
    try { s = s.normalize('NFKC'); } catch (e) {}
    return s.replace(/[\s\u3000・.\-_]/g, '').toLowerCase();
  }
  function findOpponentLogo(name) {
    var teams = get(state.config, 'opponents.teams') || [];
    var n = normTeam(name);
    if (!n || !teams.length) return null;
    function keysOf(t) { return [t.name].concat(t.aliases || []).map(normTeam).filter(Boolean); }
    var i, t, keys;
    for (i = 0; i < teams.length; i++) {            // 1. 完全一致（表記ゆれ吸収後）
      t = teams[i];
      if (t && t.logo && keysOf(t).indexOf(n) >= 0) return t.logo;
    }
    for (i = 0; i < teams.length; i++) {            // 2. 片方がもう片方を含む（3文字以上）
      t = teams[i];
      if (!t || !t.logo) continue;
      keys = keysOf(t).filter(function (k) { return k.length >= 3; });
      if (n.length >= 3 && keys.some(function (k) { return n.indexOf(k) >= 0 || k.indexOf(n) >= 0; })) return t.logo;
    }
    return null;
  }
  function teamInitial(name) {
    var s = String(name || '');
    try { s = s.normalize('NFKC'); } catch (e) {}
    var core = s
      .replace(/ジュニアユース|ジュニア|ユース|スポーツ少年団|サッカー少年団|少年団|サッカースクール|サッカークラブ|フットボールクラブ|クラブ|U-?\d{1,2}/gi, ' ')
      .replace(/(^|[^A-Za-z])(J\.?F\.?C\.?|F\.?C\.?|S\.?C\.?|A\.?C\.?)(?=$|[^A-Za-z])/g, '$1 ')
      .replace(/\s+/g, ' ').trim();
    var ch = Array.from(core || s.trim())[0] || '?';
    return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
  }
  function teamColor(name) {
    var n = normTeam(name), h = 0;
    for (var i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
    var pal = ['#185FA5', '#993C1D', '#534AB7', '#993556', '#854F0B', '#3C3489', '#A32D2D', '#0C447C', '#72243E', '#712B13'];
    return pal[h % pal.length];
  }
  function opponentCrestHTML(name) {
    return '<div class="nm-logo-away is-crest" aria-hidden="true">' +
      '<svg class="nm-crest" viewBox="0 0 58 64">' +
        '<path d="M29 2 L54 10 V32 C54 48 42 58 29 62 C16 58 4 48 4 32 V10 Z" fill="' + teamColor(name) + '"/>' +
        '<path d="M29 7 L49 13.5 V32 C49 45 39.5 53.5 29 57 C18.5 53.5 9 45 9 32 V13.5 Z" fill="none" stroke="rgba(255,255,255,0.55)" stroke-width="1.2"/>' +
        '<text x="29" y="34" text-anchor="middle" dominant-baseline="central" fill="#fff" font-family="Oswald, \'Noto Sans JP\', sans-serif" font-weight="700" font-size="24">' + escapeHTML(teamInitial(name)) + '</text>' +
      '</svg></div>';
  }
  function opponentBadgeHTML(name) {
    var logo = findOpponentLogo(name);
    if (!logo) return opponentCrestHTML(name);
    return '<div class="nm-logo-away has-img"><img src="' + escapeHTML(logo) + '" alt="' + escapeHTML(name) + ' ロゴ" class="nm-logo-img" data-opp="' + escapeHTML(name) + '"></div>';
  }
  // 指定カテゴリーの直近の試合（試合管理データ＋未確定の告知）を1件返す
  function nextMatchForCategory(matches, schedules, cat) {
    var today = new Date();
    today.setHours(0, 0, 0, 0);

    // カテゴリー未設定の試合／告知はどのタブでも対象に含める（設定漏れで消えてしまわないように）
    function inCategory(itemCat) {
      if (!itemCat) return true;
      var tab = tabForCategory(itemCat, state.categories);
      return tab ? normCat(tab) === normCat(cat) : true;
    }

    var fromMatches = matches.filter(function (m) {
      if (m.result && m.result.myScore != null && m.result.oppScore != null) return false;
      var d = toDate(m.date);
      if (!d || d < today) return false;
      return inCategory(m.category);
    });

    // 結果が出た試合も含めて、試合データがある日付＋相手の告知は重ねて出さない
    var matchKeys = {};
    matches.forEach(function (m) { matchKeys[m.date + '|' + (m.opponent || '')] = true; });

    var fromSchedules = (schedules || [])
      .filter(function (sc) {
        var d = toDate(sc.date);
        if (!d || d < today) return false;
        if (matchKeys[sc.date + '|' + (sc.opponent || '')]) return false;
        return inCategory(sc.category);
      })
      .map(scheduleToMatchShape);

    function timeKey(tm) { return /^\d{1,2}:\d{2}$/.test(tm || '') ? (tm.length === 4 ? '0' + tm : tm) : '99:99'; }
    return fromMatches.concat(fromSchedules)
      .sort(function (a, b) {
        var dd = (toDate(a.date) || 0) - (toDate(b.date) || 0);
        if (dd) return dd;
        return timeKey(a.time) < timeKey(b.time) ? -1 : timeKey(a.time) > timeKey(b.time) ? 1 : 0;
      })[0] || null;
  }

  function nextMatchCardHTML(cat, next) {
    var catLabel = dispCat(cat);
    if (!next) {
      return '<div class="match-next-panel"><div class="nm-inner">' +
        '<div class="nm-left">' +
          '<div class="nm-badge-row"><div class="nm-badge">NEXT MATCH</div><span class="nm-cat">' + escapeHTML(catLabel) + '</span></div>' +
          '<div class="nm-comp">予定されている試合はありません</div>' +
        '</div>' +
      '</div></div>';
    }

    var dateDisp = next.date ? next.date.replace(/-/g, '.') : '';
    var day = dayLabel(next.date);
    var kickoff = next.time || next.kickoff || '';
    var venue = next.venue || '';
    var comp = next.competitionName || next.type || '';
    var opp = next.opponent || '';
    var clubName = state.config && state.config.club
      ? (state.config.club.nickname || state.config.club.shortName || state.config.club.name || '')
      : '';
    var logoSrc = get(state.config, 'design.logo');

    return '<div class="match-next-panel"><div class="nm-inner">' +
      '<div class="nm-left">' +
        '<div class="nm-badge-row">' +
          '<div class="nm-badge">NEXT MATCH</div>' +
          '<span class="nm-cat">' + escapeHTML(catLabel) + '</span>' +
        '</div>' +
        '<div class="nm-comp">' + escapeHTML(comp) + '</div>' +
        '<div class="nm-date-row">' +
          '<span class="nm-date-num">' + escapeHTML(dateDisp) + '</span>' +
          '<span class="nm-day">' + escapeHTML(day) + '</span>' +
        '</div>' +
        '<div class="nm-detail">KICK OFF &nbsp;' + escapeHTML(kickoff) + '<br>' + escapeHTML(venue) + '</div>' +
      '</div>' +
      '<div class="nm-center">' +
        '<div class="nm-team">' +
          '<div class="nm-logo-home">' + (logoSrc ? '<img src="' + escapeHTML(logoSrc) + '" alt="" class="nm-logo-img">' : '') + '</div>' +
          '<div class="nm-team-name">' + escapeHTML(clubName) + '</div>' +
        '</div>' +
        '<div class="nm-vs">VS</div>' +
        '<div class="nm-team">' +
          opponentBadgeHTML(opp) +
          '<div class="nm-team-name">' + escapeHTML(opp) + '</div>' +
        '</div>' +
      '</div>' +
    '</div>' +
    '<div class="nm-actions"><a href="matches.html" class="nm-btn nm-btn-dark">試合詳細</a></div>' +
    '</div>';
  }

  // カテゴリータブに関係なく、各カテゴリーの次の試合を横並びで表示する
  function renderNextMatch(matches, schedules) {
    var container = document.getElementById('next-match-grid');
    if (!container) return;
    var section = container.closest('.next-match-section');

    var results = state.categories.map(function (cat) {
      return { cat: cat, next: nextMatchForCategory(matches, schedules, cat) };
    });
    var anyFound = results.some(function (r) { return !!r.next; });

    if (!anyFound) {
      container.style.display = 'none';
      if (section) section.style.display = 'none';
      return;
    }
    container.style.display = '';
    if (section) section.style.display = '';

    container.innerHTML = results.map(function (r) { return nextMatchCardHTML(r.cat, r.next); }).join('');

    Array.prototype.forEach.call(container.querySelectorAll('img[data-opp]'), function (img) {
      img.addEventListener('error', function () {
        var box = img.parentNode;
        if (box && box.parentNode) box.outerHTML = opponentCrestHTML(img.getAttribute('data-opp'));
      });
    });
  }

  function renderResults(matches) {
    var results = matches
      .filter(function (m) {
        if (!m.result) return false;
        if (m.result.publish === false) return false;
        if (m.result.myScore == null || m.result.oppScore == null) return false;
        return true;
      })
      .sort(function (a, b) {
        return (toDate(b.date) || 0) - (toDate(a.date) || 0);
      })
      .slice(0, 4);

    var clubName = state.config && state.config.club ? state.config.club.name || 'FC' : 'FC';

    if (results.length === 0) {
      setHTML('results-list', '<p class="no-data">現在表示できる試合結果はありません</p>');
      return;
    }

    state.visibleResults = results;
    var html = results.map(function (m, i) {
      var rs = m.result.resultStr || '';
      var rc = resultClass(rs);
      var rl = resultLetter(rs);
      return '<div class="result-row" style="cursor:pointer" onclick="AuroraConnector.openMatchDetail(' + i + ')">' +
        '<span class="result-date">' + escapeHTML(m.date ? m.date.slice(5).replace('-', '.') : '') + '</span>' +
        '<span class="result-home">' + escapeHTML(clubName) + '</span>' +
        '<span class="result-score">' +
          '<span class="score-num">' + m.result.myScore + '</span>' +
          '<span class="score-sep">-</span>' +
          '<span class="score-num">' + m.result.oppScore + '</span>' +
        '</span>' +
        '<span class="result-opp">' + escapeHTML(m.opponent || '') + '</span>' +
        '<span class="result-badge ' + rc + '">' + rl + '</span>' +
        '</div>';
    }).join('');

    setHTML('results-list', html);
  }

  // ── 試合詳細（既存のニュース詳細モーダルを流用して表示）────
  function findLinkedPost(m) {
    var r = m.result || {};
    var posts = state.allNews || [];
    var found = null;
    if (r.grandeNewsId) {
      found = posts.filter(function (p) { return p && p.id === r.grandeNewsId; })[0];
    }
    if (!found && m.opponent) {
      found = posts.filter(function (p) {
        return p && p.type === '試合結果' && p.date === m.date && String(p.title || '').indexOf(m.opponent) >= 0;
      })[0];
    }
    return found || null;
  }

  function openMatchDetail(idx) {
    var m = state.visibleResults && state.visibleResults[idx];
    if (!m || !m.result) return;
    var overlay = document.getElementById('news-detail-overlay');
    if (!overlay) return;
    var r = m.result;
    var post = findLinkedPost(m);
    var clubName = state.config && state.config.club
      ? (state.config.club.nickname || state.config.club.shortName || state.config.club.name || '')
      : '';

    var rl = resultLetter(r.resultStr || '');
    var tagColor = rl === 'WIN' ? '#1f8a4c' : rl === 'LOSE' ? '#d24b52' : '#86868f';
    var tagEl = document.getElementById('news-detail-tag');
    if (tagEl) { tagEl.textContent = rl; tagEl.style.color = tagColor; tagEl.style.borderColor = tagColor; }
    setText('news-detail-date', formatDate(m.date));
    setText('news-detail-title', clubName + ' ' + r.myScore + ' - ' + r.oppScore + ' ' + (m.opponent || ''));

    var lines = [];
    var comp = m.competition || m.competitionName || m.type || '';
    if (comp) lines.push('🏆 ' + comp);
    if (m.venue) lines.push('📍 ' + m.venue);
    if (m.time) lines.push('⏰ ' + m.time + ' キックオフ');
    var scorers = [];
    if (post && Array.isArray(post.scorers) && post.scorers.length) {
      scorers = post.scorers.map(function (s) { return s.name + (s.goals > 1 ? ' ×' + s.goals : ''); });
    } else if (Array.isArray(r.goals)) {
      var count = {};
      r.goals.forEach(function (g) { if (g.scorer) count[g.scorer] = (count[g.scorer] || 0) + 1; });
      scorers = Object.keys(count).map(function (k) { return k + (count[k] > 1 ? ' ×' + count[k] : ''); });
    }
    if (scorers.length) lines.push('⚽ 得点者：' + scorers.join('、'));
    var body = lines.join('\n');
    if (post && post.body) body += (body ? '\n\n' : '') + post.body;
    var bodyEl = document.getElementById('news-detail-body');
    if (bodyEl) bodyEl.textContent = body;

    var imgEl = document.getElementById('news-detail-image');
    var imgSrc = r.imageUrl || (post && post.image) || '';
    if (imgEl) {
      if (imgSrc) { imgEl.src = imgSrc; imgEl.classList.add('show'); }
      else { imgEl.removeAttribute('src'); imgEl.classList.remove('show'); }
    }
    overlay.classList.add('open');
  }

  // ── ニュース描画 ────────────────────────────────────────

  function renderNews(items) {
    var f = state.config && state.config.features || {};
    if (f.showNews === false) {
      setHTML('news-list', '');
      return;
    }

    var sorted = items
      .filter(function (n) { return n && n.title; })
      .sort(function (a, b) {
        return (toDate(b.date) || 0) - (toDate(a.date) || 0);
      })
      .slice(0, 5);

    if (sorted.length === 0) {
      setHTML('news-list', '<p class="no-data">現在お知らせはありません</p>');
      return;
    }

    // カテゴリ別の色
    function catColor(cat) {
      if (!cat) return '#46464d';
      if (/試合|結果/i.test(cat)) return '#e3001b';
      if (/スクール|体験/i.test(cat)) return '#1f8a4c';
      if (/クラブ|お知らせ/i.test(cat)) return '#46464d';
      return '#b8870b';
    }

    state.visibleNews = sorted;

    var html = sorted.map(function (n, i) {
      // Match Planner は category / type で保存するため n.cat も参照
      var cat = n.cat || n.category || n.type || 'お知らせ';
      // ナイトモードでは配色が暗いため、データ側の濃いカテゴリ色は使わず
      // CSS のアクセント色に任せる（インライン指定は CSS より強いため）
      var night = document.documentElement.getAttribute('data-theme') === 'night';
      var cc = night ? 'var(--main-color)' : catColor(cat);
      return '<a href="news.html" class="news-row" onclick="AuroraConnector.openNewsDetail(' + i + '); return false;">' +
        '<span class="news-date">' + escapeHTML(formatDate(n.date)) + '</span>' +
        '<span class="news-tag" style="color:' + cc + ';border-color:' + cc + ';">' + escapeHTML(cat) + '</span>' +
        '<span class="news-title">' + escapeHTML(n.title) + '</span>' +
        '<span class="news-arrow">›</span>' +
        '</a>';
    }).join('');

    setHTML('news-list', html);
  }

  // ── ニュース詳細モーダル ────────────────────────────────

  function openNewsDetail(idx) {
    var n = state.visibleNews && state.visibleNews[idx];
    if (!n) return;
    var overlay = document.getElementById('news-detail-overlay');
    if (!overlay) return;
    var cat = n.cat || n.category || n.type || 'お知らせ';
    setText('news-detail-tag', cat);
    setText('news-detail-date', formatDate(n.date));
    setText('news-detail-title', n.title || '');
    var bodyEl = document.getElementById('news-detail-body');
    if (bodyEl) bodyEl.textContent = n.body || '';
    var imgEl = document.getElementById('news-detail-image');
    if (imgEl) {
      if (n.image) { imgEl.src = n.image; imgEl.classList.add('show'); }
      else { imgEl.removeAttribute('src'); imgEl.classList.remove('show'); }
    }
    overlay.classList.add('open');
  }
  function closeNewsDetail() {
    var overlay = document.getElementById('news-detail-overlay');
    if (overlay) overlay.classList.remove('open');
  }

  // ── ティッカー描画 ──────────────────────────────────────

  function renderTicker(items) {
    var container = document.getElementById('ticker-inner');
    if (!container) return;
    var texts = items
      .filter(function (n) { return n && n.title; })
      .slice(0, 6)
      .map(function (n) { return n.title; });
    if (texts.length === 0) return;
    // 2倍にしてシームレスループ
    var doubled = texts.concat(texts);
    container.innerHTML = doubled.map(function (t) {
      return '<span class="ticker-item">▶&nbsp;&nbsp;' + escapeHTML(t) + '</span>';
    }).join('');
  }

  // ── エントリーポイント ──────────────────────────────────

  async function init() {
    var closeBtn = document.getElementById('news-detail-close');
    if (closeBtn) closeBtn.addEventListener('click', closeNewsDetail);
    var overlay = document.getElementById('news-detail-overlay');
    if (overlay) overlay.addEventListener('click', function (e) { if (e.target === overlay) closeNewsDetail(); });

    try {
      state.config = await loadConfig();
    } catch (err) {
      console.error('[AuroraConnector] config読込失敗:', err.message);
      return;
    }

    var cats = state.config.matchCategories || ['U-15'];
    state.categories = cats;
    state.activeCategory = cats[0];
    renderTabs();

    var f = state.config.features || {};

    // 試合データ
    if (f.showResults !== false || f.showSchedule !== false) {
      try {
        state.allMatches = await fetchMatches(state.config);
      } catch (err) {
        if (err.code !== 'UNCONFIGURED') {
          console.error('[AuroraConnector] matches:', err.message);
        }
      }
      try {
        state.allSchedules = await fetchSchedules(state.config);
      } catch (err) {
        if (err.code !== 'UNCONFIGURED') {
          console.error('[AuroraConnector] schedules:', err.message);
        }
      }
    }
    // ネクストマッチは選択中のカテゴリータブに連動する（タブ切替時にも再描画される）
    renderNextMatch(state.allMatches, state.allSchedules);
    renderMatchSection();

    // ニュースデータ
    if (f.showNews !== false) {
      try {
        state.allNews = await fetchNews(state.config);
        renderNews(state.allNews);
        renderTicker(state.allNews);
      } catch (err) {
        if (err.code !== 'UNCONFIGURED') {
          console.error('[AuroraConnector] news:', err.message);
        }
        setHTML('news-list', '<p class="no-data">現在お知らせはありません</p>');
      }
    }

    // 取得済みデータを他のスクリプト（マッチデー演出等）へ通知する
    try {
      document.dispatchEvent(new CustomEvent('grande:data', {
        detail: {
          matches: state.allMatches,
          schedules: state.allSchedules,
          news: state.allNews,
          config: state.config,
        }
      }));
    } catch (e) { /* IE等は無視 */ }
  }

  return { init: init, openNewsDetail: openNewsDetail, closeNewsDetail: closeNewsDetail, openMatchDetail: openMatchDetail };

})();

document.addEventListener('DOMContentLoaded', function () {
  AuroraConnector.init();
});
