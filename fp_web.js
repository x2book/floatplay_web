/* FloatPlay Web - 유튜브 IFrame Player 기반 웹 버전
 * 안드로이드/iOS 앱의 기능 중 브라우저에서 가능한 것만 옮김
 * - 주소/검색어 입력, 붙여넣기, 앱 안 검색(API 키 있을 때), 최근 재생
 * - 페이지 안 작은 창(드래그), 아이콘(버블)으로 숨기기, 투명도, 반복, 재생목록 이전/다음
 * - ?url=유튜브주소 / ?q=검색어 로 열면 바로 실행 (아이폰 단축어 공유용)
 */
(function () {
  'use strict';

  /* ───────── 저장 ───────── */
  var FP_PREF_KEY = 'fp_web_prefs';
  var FP_RECENT_KEY = 'fp_web_recent';
  var fp_prefs = { autoplay: true, startMini: false, edge: true, alpha: 70, key: '', loop: false };

  function fp_load_json(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function fp_save_json(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {}
  }
  (function () {
    var saved = fp_load_json(FP_PREF_KEY, {});
    for (var k in saved) if (Object.prototype.hasOwnProperty.call(fp_prefs, k)) fp_prefs[k] = saved[k];
  })();
  function fp_save_prefs() { fp_save_json(FP_PREF_KEY, fp_prefs); }

  /* ───────── DOM ───────── */
  function fp_el(id) { return document.getElementById(id); }
  var fp_body = document.body;
  var fp_input = fp_el('fp_input_text');
  var fp_area = fp_el('fp_player_area');
  var fp_win = fp_el('fp_player_win');
  var fp_video_wrap = fp_el('fp_win_video');
  var fp_title_el = fp_el('fp_win_title');
  var fp_toggle_btn = fp_el('fp_toggle_btn');
  var fp_loop_btn = fp_el('fp_loop_btn');
  var fp_msg = fp_el('fp_msg_box');
  var fp_bubble = fp_el('fp_bubble');
  var fp_toast_el = fp_el('fp_toast');

  var fp_toast_timer = 0;
  function fp_toast(text) {
    fp_toast_el.textContent = text;
    fp_toast_el.classList.add('fp_on');
    clearTimeout(fp_toast_timer);
    fp_toast_timer = setTimeout(function () { fp_toast_el.classList.remove('fp_on'); }, 2200);
  }
  function fp_show_msg(text) {
    fp_msg.textContent = text || '';
    fp_msg.classList.toggle('fp_on', !!text);
  }

  /* ───────── 유튜브 주소 파싱 (앱의 YtLink 와 같은 규칙) ───────── */
  function fp_parse(raw) {
    var text = String(raw || '').trim();
    if (!text) return null;
    var um = text.match(/https?:\/\/\S+/);
    var url = um ? um[0] : text;
    var vid = null;
    var pats = [/youtu\.be\/([A-Za-z0-9_-]{11})/, /[?&]v=([A-Za-z0-9_-]{11})/, /\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/];
    for (var i = 0; i < pats.length && !vid; i++) { var m = url.match(pats[i]); if (m) vid = m[1]; }
    if (!vid && /^[A-Za-z0-9_-]{11}$/.test(text)) vid = text;
    var lm = url.match(/[?&]list=([A-Za-z0-9_-]+)/);
    var tm = url.match(/[?&](?:t|start)=([0-9hms]+)/);
    var list = lm ? lm[1] : null;
    if (!vid && !list) return null;
    return { video: vid, list: list, start: tm ? fp_parse_time(tm[1]) : 0 };
  }
  function fp_parse_time(t) {
    if (/^\d+$/.test(t)) return parseInt(t, 10);
    var total = 0, re = /(\d+)([hms])/g, m;
    while ((m = re.exec(t))) total += parseInt(m[1], 10) * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1);
    return total;
  }
  function fp_clean_url(t) {
    if (t.video) {
      var s = 'https://www.youtube.com/watch?v=' + t.video;
      if (t.list) s += '&list=' + t.list;
      if (t.start > 0) s += '&t=' + t.start + 's';
      return s;
    }
    return 'https://www.youtube.com/playlist?list=' + t.list;
  }

  /* ───────── 플레이어 ───────── */
  var fp_player = null;
  var fp_api_ready = false;
  var fp_pending = null;
  var fp_target = null;
  var fp_playing = false;
  var fp_title = 'FloatPlay';
  var fp_alpha_levels = [1, 0.7, 0.4];
  var fp_alpha_idx = 0;
  var fp_start_check = 0;

  function fp_load_api() {
    if (window.YT && window.YT.Player) { fp_api_ready = true; return; }
    var tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.onerror = function () { fp_show_msg('YouTube 플레이어를 불러오지 못했습니다. 인터넷 연결을 확인하세요.'); };
    document.head.appendChild(tag);
  }
  window.onYouTubeIframeAPIReady = function () {
    fp_api_ready = true;
    if (fp_pending) { var t = fp_pending; fp_pending = null; fp_create(t); }
  };

  function fp_play_target(t, title) {
    fp_target = t;
    fp_show_msg('');
    fp_set_title(title || '불러오는 중…');
    fp_area.classList.add('fp_player_on');
    if (fp_prefs.startMini) fp_set_mini(true);
    if (fp_body.classList.contains('fp_hidden')) fp_restore();
    fp_add_recent(t, title);
    if (!fp_api_ready) { fp_pending = t; fp_load_api(); return; }
    fp_create(t);
  }

  /* 영상마다 iframe 을 새로 만든다 (재생목록+특정 영상, 시작 시간을 가장 확실하게 적용) */
  function fp_create(t) {
    if (fp_player) { try { fp_player.destroy(); } catch (e) {} fp_player = null; }
    fp_video_wrap.innerHTML = '';
    var box = document.createElement('div');
    box.id = 'fp_yt_box';
    box.className = 'fp_yt_box';
    fp_video_wrap.appendChild(box);

    var vars = { autoplay: 1, playsinline: 1, rel: 0, fs: 1, start: t.start || 0, origin: location.origin };
    if (t.list) { vars.listType = 'playlist'; vars.list = t.list; }
    var opts = {
      width: '100%', height: '100%', playerVars: vars,
      events: { onReady: fp_on_ready, onStateChange: fp_on_state, onError: fp_on_error }
    };
    if (t.video) opts.videoId = t.video;
    fp_playing = false;
    fp_update_buttons();
    fp_player = new YT.Player('fp_yt_box', opts);
  }

  function fp_on_ready() {
    try { fp_player.playVideo(); } catch (e) {}
    fp_report_title();
    // 아이폰 Safari 는 소리 있는 자동재생을 막는 경우가 많음 → 안내
    clearTimeout(fp_start_check);
    fp_start_check = setTimeout(function () {
      if (!fp_playing && fp_player) fp_toast('재생이 시작되지 않으면 영상의 ▶ 를 한 번 눌러 주세요');
    }, 2500);
  }

  function fp_report_title() {
    try {
      var d = fp_player.getVideoData();
      if (d && d.title) { fp_set_title(d.title); fp_update_recent_title(d.title); }
    } catch (e) {}
  }

  /* -1 미시작, 0 종료, 1 재생, 2 일시정지, 3 버퍼링, 5 대기 */
  function fp_on_state(ev) {
    var s = ev.data;
    if (s === 1) { fp_playing = true; fp_report_title(); }
    else if (s === 0 || s === 2 || s === -1 || s === 5) fp_playing = false;
    if (s === 0 && fp_prefs.loop) {
      if (fp_target && fp_target.list) fp_player.playVideoAt(0); else { fp_player.seekTo(0, true); fp_player.playVideo(); }
    }
    fp_update_buttons();
  }

  function fp_on_error(ev) {
    var map = { 2: '잘못된 영상 주소입니다.', 5: 'HTML5 재생 오류입니다.', 100: '삭제되었거나 비공개 영상입니다.', 101: '업로더가 외부 재생(임베드)을 막아둔 영상입니다.', 150: '업로더가 외부 재생(임베드)을 막아둔 영상입니다.', 153: '플레이어 설정 오류(리퍼러). https 주소로 연 페이지인지 확인하세요.' };
    var text = map[ev.data] || ('재생 오류 ' + ev.data);
    fp_playing = false;
    fp_set_title('오류 ' + ev.data);
    fp_show_msg(text);
    fp_update_buttons();
  }

  function fp_set_title(t) {
    fp_title = t;
    fp_title_el.textContent = t;
    document.title = fp_playing ? '▶ ' + t : 'FloatPlay';
  }

  function fp_update_buttons() {
    fp_toggle_btn.textContent = fp_playing ? '❚❚' : '▶';
    fp_bubble.textContent = fp_playing ? '❚❚' : '▶';
    fp_loop_btn.classList.toggle('fp_on', !!fp_prefs.loop);
    document.title = fp_playing ? '▶ ' + fp_title : 'FloatPlay';
  }

  function fp_toggle() {
    if (!fp_player || !fp_player.getPlayerState) return;
    var s = fp_player.getPlayerState();
    if (s === 1 || s === 3) fp_player.pauseVideo(); else fp_player.playVideo();
  }
  function fp_seek_by(sec) {
    if (!fp_player || !fp_player.getCurrentTime) return;
    fp_player.seekTo(Math.max(0, fp_player.getCurrentTime() + sec), true);
  }
  function fp_next() { if (!fp_player) return; if (fp_target && fp_target.list) fp_player.nextVideo(); else fp_seek_by(10); }
  function fp_prev() { if (!fp_player) return; if (fp_target && fp_target.list) fp_player.previousVideo(); else fp_seek_by(-10); }

  function fp_close() {
    if (fp_player) { try { fp_player.destroy(); } catch (e) {} fp_player = null; }
    fp_video_wrap.innerHTML = '<div class="fp_yt_box" id="fp_yt_box"></div>';
    fp_playing = false;
    fp_target = null;
    fp_area.classList.remove('fp_player_on');
    fp_set_mini(false);
    fp_body.classList.remove('fp_hidden');
    fp_set_alpha(0, true);
    fp_show_msg('');
    fp_set_title('FloatPlay');
    fp_update_buttons();
  }

  /* ───────── 작은 창 (페이지 안에서 떠 있는 창, 상단 바로 드래그) ───────── */
  function fp_set_mini(on) {
    fp_area.classList.toggle('fp_mini', on);
    fp_win.style.left = ''; fp_win.style.top = ''; fp_win.style.right = ''; fp_win.style.bottom = '';
    fp_el('fp_mini_btn').textContent = on ? '▣' : '▭';
  }

  fp_drag(fp_el('fp_win_bar'), {
    canStart: function (e) { return fp_area.classList.contains('fp_mini') && !e.target.closest('button'); },
    start: function () { var r = fp_win.getBoundingClientRect(); return { x: r.left, y: r.top }; },
    move: function (p) {
      var r = fp_win.getBoundingClientRect();
      var x = Math.min(Math.max(p.x, -r.width + 80), innerWidth - 80);
      var y = Math.min(Math.max(p.y, 0), innerHeight - 40);
      fp_win.style.right = 'auto'; fp_win.style.bottom = 'auto';
      fp_win.style.left = x + 'px'; fp_win.style.top = y + 'px';
    }
  });

  /* ───────── 아이콘(버블)으로 숨기기: 플레이어는 거의 투명하게 두고 계속 재생 ───────── */
  var fp_bubble_pos = fp_load_json('fp_web_bubble', null);

  function fp_to_bubble() {
    if (!fp_area.classList.contains('fp_mini')) fp_set_mini(true);
    fp_body.classList.add('fp_hidden');
    fp_apply_bubble_style();
    fp_place_bubble(fp_bubble_pos ? fp_bubble_pos.x : innerWidth, fp_bubble_pos ? fp_bubble_pos.y : innerHeight * 0.6, true);
  }
  function fp_restore() { fp_body.classList.remove('fp_hidden'); }

  function fp_apply_bubble_style() { fp_bubble.style.opacity = String(fp_prefs.alpha / 100); }

  function fp_place_bubble(cx, cy, snap) {
    var size = fp_bubble.offsetWidth || 48;
    if (snap) {
      var hide = fp_prefs.edge ? size / 2 : 0;
      cx = cx < innerWidth / 2 ? size / 2 - hide : innerWidth - size / 2 + hide;
      cy = Math.min(Math.max(cy, size / 2 + 20), innerHeight - size / 2 - 20);
      fp_bubble_pos = { x: cx, y: cy };
      fp_save_json('fp_web_bubble', fp_bubble_pos);
    }
    fp_bubble.style.transform = 'translate(' + (cx - size / 2) + 'px,' + (cy - size / 2) + 'px)';
    fp_bubble.dataset.cx = cx; fp_bubble.dataset.cy = cy;
  }

  fp_drag(fp_bubble, {
    canStart: function () { return true; },
    start: function () { return { x: +fp_bubble.dataset.cx || 0, y: +fp_bubble.dataset.cy || 0 }; },
    move: function (p) { fp_place_bubble(p.x, p.y, false); },
    end: function (p, moved) { if (moved) fp_place_bubble(p.x, p.y, true); },
    tap: function () { fp_restore(); },
    longPress: function () { fp_toast(fp_playing ? '일시정지' : '재생'); fp_toggle(); }
  });

  /* ───────── 투명도: 영상 영역만 100 → 70 → 40% 순환, 길게 누르면 100% ───────── */
  function fp_set_alpha(idx, quiet) {
    fp_alpha_idx = idx;
    fp_video_wrap.style.opacity = String(fp_alpha_levels[idx]);
    if (!quiet) fp_toast(idx === 0 ? '창 불투명도 100% (원래대로)' : '창 불투명도 ' + Math.round(fp_alpha_levels[idx] * 100) + '% · ◐ 길게 누르면 원래대로');
  }
  fp_drag(fp_el('fp_alpha_btn'), {
    canStart: function () { return true; },
    start: function () { return { x: 0, y: 0 }; },
    move: function () {},
    tap: function () { fp_set_alpha((fp_alpha_idx + 1) % fp_alpha_levels.length); },
    longPress: function () { fp_set_alpha(0); }
  });

  /* ───────── 드래그 / 탭 / 길게 누르기 공통 처리 ───────── */
  function fp_drag(el, h) {
    var sx = 0, sy = 0, ox = 0, oy = 0, moved = false, long_fired = false, timer = 0, active = false, last = { x: 0, y: 0 };
    el.addEventListener('pointerdown', function (e) {
      if (!h.canStart(e)) return;
      active = true; moved = false; long_fired = false;
      var o = h.start(); ox = o.x; oy = o.y; sx = e.clientX; sy = e.clientY; last = { x: ox, y: oy };
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      if (h.longPress) timer = setTimeout(function () { if (!moved) { long_fired = true; h.longPress(); } }, 600);
      e.preventDefault();
    });
    el.addEventListener('pointermove', function (e) {
      if (!active) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 8) { moved = true; clearTimeout(timer); }
      if (moved) { last = { x: ox + dx, y: oy + dy }; h.move(last); }
    });
    function fp_up(e) {
      if (!active) return;
      active = false; clearTimeout(timer);
      if (h.end) h.end(last, moved);
      if (!moved && !long_fired && e.type === 'pointerup' && h.tap) h.tap();
    }
    el.addEventListener('pointerup', fp_up);
    el.addEventListener('pointercancel', fp_up);
    if (h.tap) el.addEventListener('click', function (e) { e.preventDefault(); });
  }

  /* ───────── 검색 ───────── */
  var fp_search_area = fp_el('fp_search_area');
  var fp_result_list = fp_el('fp_result_list');

  function fp_search(q) {
    q = String(q || '').trim();
    if (!q) { fp_toast('검색어를 입력하세요'); return; }
    if (!fp_prefs.key) {
      // API 키가 없으면 유튜브 검색을 새 탭으로 → 영상 [공유]→[링크 복사] 후 돌아와 붙여넣기
      window.open('https://m.youtube.com/results?search_query=' + encodeURIComponent(q), '_blank');
      fp_toast('유튜브에서 영상 [공유] → [링크 복사] 후 여기로 돌아와 붙여넣기');
      return;
    }
    fp_el('fp_search_title').textContent = '“' + q + '” 검색 중…';
    fp_search_area.classList.add('fp_on');
    fp_result_list.innerHTML = '';
    var url = 'https://www.googleapis.com/youtube/v3/search?part=snippet&maxResults=20&type=video,playlist&q=' +
      encodeURIComponent(q) + '&key=' + encodeURIComponent(fp_prefs.key);
    fetch(url).then(function (r) { return r.json(); }).then(function (data) {
      if (data.error) throw new Error(data.error.message || 'API 오류');
      fp_el('fp_search_title').textContent = '“' + q + '” 검색 결과';
      var items = (data.items || []).map(function (it) {
        var sn = it.snippet || {};
        var t = it.id.videoId ? { video: it.id.videoId, list: null, start: 0 } : { video: null, list: it.id.playlistId, start: 0 };
        return {
          target: t,
          title: fp_decode(sn.title || ''),
          sub: (it.id.playlistId ? '재생목록 · ' : '') + fp_decode(sn.channelTitle || ''),
          thumb: sn.thumbnails && sn.thumbnails.medium ? sn.thumbnails.medium.url : ''
        };
      });
      fp_render_list(fp_result_list, items, false);
      if (!items.length) fp_result_list.innerHTML = '<li class="fp_result_sub">결과가 없습니다</li>';
    }).catch(function (err) {
      fp_el('fp_search_title').textContent = '검색 실패';
      fp_toast('검색 실패: ' + err.message + ' (API 키·하루 사용량 확인)');
    });
  }

  function fp_decode(s) {
    var d = document.createElement('textarea');
    d.innerHTML = s;
    return d.value;
  }

  function fp_pick(item) {
    var url = fp_clean_url(item.target);
    fp_input.value = url;
    if (fp_prefs.autoplay) {
      fp_play_target(item.target, item.title);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      fp_toast('주소를 가져왔습니다. ▶ 재생을 누르세요');
    }
  }

  /* ───────── 최근 재생 ───────── */
  var fp_recent = fp_load_json(FP_RECENT_KEY, []);

  function fp_add_recent(t, title) {
    var url = fp_clean_url(t);
    fp_recent = fp_recent.filter(function (r) { return r.url !== url; });
    fp_recent.unshift({ url: url, title: title || url, time: Date.now() });
    fp_recent = fp_recent.slice(0, 30);
    fp_save_json(FP_RECENT_KEY, fp_recent);
    fp_render_recent();
  }
  function fp_update_recent_title(title) {
    if (!fp_recent.length || !fp_target) return;
    var url = fp_clean_url(fp_target);
    if (fp_recent[0].url === url && fp_recent[0].title !== title) {
      fp_recent[0].title = title;
      fp_save_json(FP_RECENT_KEY, fp_recent);
      fp_render_recent();
    }
  }
  function fp_render_recent() {
    var list = fp_el('fp_recent_list');
    var items = fp_recent.map(function (r) {
      var t = fp_parse(r.url) || { video: null, list: null, start: 0 };
      return { target: t, title: r.title, sub: r.url, thumb: t.video ? 'https://i.ytimg.com/vi/' + t.video + '/mqdefault.jpg' : '', url: r.url };
    });
    fp_render_list(list, items, true);
    fp_el('fp_recent_area').classList.toggle('fp_on', items.length > 0);
  }

  function fp_render_list(list, items, removable) {
    list.innerHTML = '';
    items.forEach(function (item) {
      var li = document.createElement('li');
      li.className = 'fp_result_item';
      var img = document.createElement('img');
      img.className = 'fp_result_thumb';
      img.alt = '';
      img.loading = 'lazy';
      if (item.thumb) img.src = item.thumb;
      var box = document.createElement('div');
      box.className = 'fp_result_text';
      var h = document.createElement('p');
      h.className = 'fp_result_title';
      h.textContent = item.title;
      var s = document.createElement('p');
      s.className = 'fp_result_sub';
      s.textContent = item.sub;
      box.appendChild(h); box.appendChild(s);
      li.appendChild(img); li.appendChild(box);
      if (removable) {
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'fp_result_del';
        del.textContent = '✕';
        del.setAttribute('aria-label', '목록에서 지우기');
        del.addEventListener('click', function (e) {
          e.stopPropagation();
          fp_recent = fp_recent.filter(function (r) { return r.url !== item.url; });
          fp_save_json(FP_RECENT_KEY, fp_recent);
          fp_render_recent();
        });
        li.appendChild(del);
      }
      li.addEventListener('click', function () {
        if (removable) { fp_input.value = item.url; fp_play_target(item.target, item.title); window.scrollTo({ top: 0, behavior: 'smooth' }); }
        else fp_pick(item);
      });
      list.appendChild(li);
    });
  }

  /* ───────── 입력 / 버튼 ───────── */
  function fp_play_input() {
    var raw = fp_input.value.trim();
    var t = fp_parse(raw);
    if (!t) {
      // 주소가 아닌 글자를 넣었으면 검색으로
      if (raw && !/^https?:/i.test(raw)) fp_search(raw); else fp_toast('유튜브 주소를 인식하지 못했습니다');
      return;
    }
    fp_input.blur();
    fp_play_target(t, null);
  }

  fp_el('fp_input_form').addEventListener('submit', function (e) { e.preventDefault(); fp_play_input(); });
  fp_el('fp_search_btn').addEventListener('click', function () { fp_input.blur(); fp_search(fp_input.value); });
  fp_el('fp_paste_btn').addEventListener('click', function () {
    if (!navigator.clipboard || !navigator.clipboard.readText) { fp_toast('입력칸을 길게 눌러 붙여넣기 하세요'); fp_input.focus(); return; }
    navigator.clipboard.readText().then(function (s) {
      fp_input.value = (s || '').trim();
      if (fp_parse(fp_input.value)) fp_play_input(); else if (!fp_input.value) fp_toast('클립보드가 비어 있습니다');
    }).catch(function () { fp_toast('입력칸을 길게 눌러 붙여넣기 하세요'); fp_input.focus(); });
  });
  fp_el('fp_search_close').addEventListener('click', function () { fp_search_area.classList.remove('fp_on'); });
  fp_el('fp_recent_clear').addEventListener('click', function () { fp_recent = []; fp_save_json(FP_RECENT_KEY, fp_recent); fp_render_recent(); });

  fp_el('fp_toggle_btn').addEventListener('click', fp_toggle);
  fp_el('fp_prev_btn').addEventListener('click', fp_prev);
  fp_el('fp_next_btn').addEventListener('click', fp_next);
  fp_el('fp_back_btn').addEventListener('click', function () { fp_seek_by(-10); });
  fp_el('fp_fwd_btn').addEventListener('click', function () { fp_seek_by(10); });
  fp_el('fp_loop_btn').addEventListener('click', function () {
    fp_prefs.loop = !fp_prefs.loop; fp_save_prefs(); fp_update_buttons();
    fp_toast(fp_prefs.loop ? '반복 재생 켜짐' : '반복 재생 꺼짐');
  });
  fp_el('fp_mini_btn').addEventListener('click', function () { fp_set_mini(!fp_area.classList.contains('fp_mini')); });
  fp_el('fp_bubble_btn').addEventListener('click', fp_to_bubble);
  fp_el('fp_close_btn').addEventListener('click', fp_close);

  /* ───────── 설정 ───────── */
  var fp_sheet = fp_el('fp_sheet');
  function fp_fill_settings() {
    fp_el('fp_set_autoplay').checked = !!fp_prefs.autoplay;
    fp_el('fp_set_startmini').checked = !!fp_prefs.startMini;
    fp_el('fp_set_edge').checked = !!fp_prefs.edge;
    fp_el('fp_set_alpha').value = fp_prefs.alpha;
    fp_el('fp_set_alpha_val').textContent = fp_prefs.alpha;
    fp_el('fp_set_key').value = fp_prefs.key || '';
  }
  fp_el('fp_open_set').addEventListener('click', function () { fp_fill_settings(); fp_sheet.classList.add('fp_on'); });
  fp_el('fp_close_set').addEventListener('click', function () { fp_sheet.classList.remove('fp_on'); });
  fp_sheet.addEventListener('click', function (e) { if (e.target === fp_sheet) fp_sheet.classList.remove('fp_on'); });
  fp_el('fp_set_autoplay').addEventListener('change', function (e) { fp_prefs.autoplay = e.target.checked; fp_save_prefs(); });
  fp_el('fp_set_startmini').addEventListener('change', function (e) { fp_prefs.startMini = e.target.checked; fp_save_prefs(); });
  fp_el('fp_set_edge').addEventListener('change', function (e) { fp_prefs.edge = e.target.checked; fp_save_prefs(); });
  fp_el('fp_set_alpha').addEventListener('input', function (e) {
    fp_prefs.alpha = parseInt(e.target.value, 10) || 70;
    fp_el('fp_set_alpha_val').textContent = fp_prefs.alpha;
    fp_apply_bubble_style(); fp_save_prefs();
  });
  fp_el('fp_set_key').addEventListener('change', function (e) { fp_prefs.key = e.target.value.trim(); fp_save_prefs(); fp_toast(fp_prefs.key ? 'API 키 저장됨' : 'API 키 지움'); });

  /* ───────── 단축어용 주소 ───────── */
  var fp_share_url = location.origin + location.pathname + '?url=';
  fp_el('fp_share_url').textContent = fp_share_url;
  fp_el('fp_share_copy').addEventListener('click', function () {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(fp_share_url).then(function () { fp_toast('복사했습니다'); }, function () { fp_toast('주소를 길게 눌러 복사하세요'); });
    } else fp_toast('주소를 길게 눌러 복사하세요');
  });

  window.addEventListener('resize', function () {
    if (fp_body.classList.contains('fp_hidden') && fp_bubble_pos) fp_place_bubble(fp_bubble_pos.x > innerWidth / 2 ? innerWidth : 0, fp_bubble_pos.y, true);
  });

  /* ───────── 시작 ───────── */
  if (location.protocol === 'file:') fp_show_msg('파일로 직접 열면 유튜브가 재생을 막습니다(오류 153). https 주소로 올려서 여세요.');
  fp_update_buttons();
  fp_render_recent();
  fp_load_api();

  // ?url=유튜브주소  /  ?v=영상ID  /  ?q=검색어  (아이폰 단축어 [공유]용)
  (function () {
    var q = new URLSearchParams(location.search);
    var raw = q.get('url') || q.get('text') || q.get('v');
    var query = q.get('q');
    if (raw) {
      fp_input.value = raw;
      var t = fp_parse(raw);
      if (t) fp_play_target(t, null); else fp_search(raw);
    } else if (query) {
      fp_input.value = query;
      fp_search(query);
    }
    if (raw || query) history.replaceState(null, '', location.pathname);
  })();
})();
