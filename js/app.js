import { firebaseConfig, ADMIN_EMAILS } from './firebase-config.js';
import { GOOGLE_MAP_ID } from './maps-config.js';
import { loadGoogleMaps, searchPlaces } from './google-maps.js';

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, signInAnonymously
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc,
  serverTimestamp, query, orderBy
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ---------------- state ----------------
let currentUser = null;
let isAdmin = false;
let isGuestUser = false;
let restaurants = [];   // [{id, name, address, lat, lng, ...}]
let reviews = [];        // [{id, restaurantId, userId, userName, rating, comment}]
let users = [];          // [{id (uid), email, displayName}]
let favorites = [];      // [{id ("uid_restaurantId"), userId, restaurantId}]
let map = null;
let mapLoading = false;
let mapRejected = false;    // Google refused the API key
let AdvancedMarker = null;  // Google's marker class, set once the map loads
let infoWindow = null;      // one shared popup, moved from pin to pin
let infoRestaurantId = null; // which place the popup is showing
let markers = new Map(); // restaurantId -> Google Maps marker
let activeRestaurantId = null;
let activeUserId = null;
let panelMode = null; // 'detail' | 'add' | 'account' | 'user'

// per-user, local-only view filters (never written to Firestore)
let filterAddedBy = '';
let filterOfficialOnly = false;
let filterSuggestedOnly = false;
let filterFavoritesOnly = false;
let reviewsBurgerOnly = false;    // Places tab: show the burger score instead of the total
let leaderboardScore = 'total';   // Leaderboard tab: 'total' | 'burger'

const CLUB_POSITIONS = [
  'Grillmaster General',
  'Chief Condiment Officer',
  'VP of Bun Quality',
  'Head of Pickle Relations',
  'Director of Extra Cheese',
  'Secretary of Secret Sauce',
  'Minister of Medium Rare',
  'Chairperson of Combo Meals',
  'Ambassador to Ketchup',
  'Senior Fry Analyst',
  'Chief Napkin Officer',
  'Director of Onion Ring Affairs',
  'Head Bun Toaster',
  'Vice President of Toppings',
  'Chief Sesame Seed Inspector',
  'Milkshake Sommelier',
  'Regional Manager, Sauce Division',
  'Keeper of the Secret Menu',
  'Chief Doneness Officer',
  'Lead Napkin Distribution Strategist',
  'Director of Char Marks',
  'Chief Lettuce Crispness Officer',
  'VP of Bacon Integration',
  'Head of Ranch Diplomacy',
  'Executive Bun Softness Auditor',
  'Chief Flipping Officer',
  'Minister of Melt Consistency',
  'Senior Squeeze Bottle Technician',
  'Director of Combo Upsizing',
  'Chief Patty Symmetry Officer',
  'VP of Drive-Thru Relations',
  'Head Curator, Wall of Fame',
  'Chief Spice Level Regulator',
  'Sultan of Special Sauce',
  'Assistant to the Grillmaster',
  'Director of Late-Night Cravings',
  'Chief Value Meal Strategist',
  'Guardian of the Deep Fryer',
  'Vice Chair, Toothpick Committee',
  'Head of Booth Seating Logistics',
  'Chief Onion Breath Ambassador',
  'Director of Bun-to-Patty Ratio',
  'Senior Ketchup Packet Wrangler',
  'Chief Mustard Diplomat',
  'Head of Crouton-Adjacent Affairs',
  'VP of Second Helpings',
  'Minister of Rare Toppings',
  'Chief Combo Meal Cartographer',
  'Director of Grease Stain Prevention',
  'Executive Ice Cube Officer',
  'Chief Bun Seed Density Officer'
];

// ---------------- DOM ----------------
const el = (id) => document.getElementById(id);
const loginScreen = el('login-screen');
const appShell = el('app-shell');
const topbar = el('topbar');
const userChip = el('user-chip');
const entryList = el('entry-list');
const emptyState = el('empty-state');
const leaderboardView = el('leaderboard-view');
const leaderboardLists = el('leaderboard-lists');
const addEntryBtn = el('add-entry-btn');
const suggestEntryBtn = el('suggest-entry-btn');
const filterAddedBySelect = el('filter-added-by');
const filterOfficialCheckbox = el('filter-official');
const filterSuggestedCheckbox = el('filter-suggested');
const filterFavoritesCheckbox = el('filter-favorites');
const panelOverlay = el('panel-overlay');
const panelBody = el('panel-body');

el('tab-places').addEventListener('click', () => setSidebarTab('places'));
el('tab-leaderboard').addEventListener('click', () => setSidebarTab('leaderboard'));

function setSidebarTab(tab) {
  el('tab-places').classList.toggle('active', tab === 'places');
  el('tab-leaderboard').classList.toggle('active', tab === 'leaderboard');
  el('places-view').classList.toggle('hidden', tab !== 'places');
  el('filters-bar').classList.toggle('hidden', tab !== 'places');
  leaderboardView.classList.toggle('hidden', tab !== 'leaderboard');
}

filterAddedBySelect.addEventListener('change', () => {
  filterAddedBy = filterAddedBySelect.value;
  renderEntryList();
  renderMarkers();
});
filterOfficialCheckbox.addEventListener('change', () => {
  filterOfficialOnly = filterOfficialCheckbox.checked;
  renderEntryList();
  renderMarkers();
});
filterSuggestedCheckbox.addEventListener('change', () => {
  filterSuggestedOnly = filterSuggestedCheckbox.checked;
  renderEntryList();
  renderMarkers();
});
filterFavoritesCheckbox.addEventListener('change', () => {
  filterFavoritesOnly = filterFavoritesCheckbox.checked;
  renderEntryList();
  renderMarkers();
});

// This one changes which score is shown, not which places, so it isn't counted as a filter.
el('burger-only').addEventListener('change', (e) => {
  reviewsBurgerOnly = e.target.checked;
  renderEntryList();
});
leaderboardView.querySelectorAll('[data-score]').forEach(btn => {
  btn.addEventListener('click', () => {
    leaderboardScore = btn.dataset.score;
    leaderboardView.querySelectorAll('[data-score]').forEach(b => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-pressed', String(b === btn));
    });
    renderLeaderboard();
  });
});

// Filters start hidden. The count shows how many are on, even while hidden.
el('filters-toggle').addEventListener('click', () => {
  const isHidden = el('filters-options').classList.toggle('hidden');
  el('filters-toggle').setAttribute('aria-expanded', String(!isHidden));
  el('filters-toggle-label').textContent = isHidden ? 'Show' : 'Hide';
});
el('filters-options').addEventListener('change', () => {
  const count = [filterAddedBy, filterOfficialOnly, filterSuggestedOnly, filterFavoritesOnly].filter(Boolean).length;
  el('filters-count').textContent = `${count} on`;
  el('filters-count').classList.toggle('hidden', !count);
});

// ---------------- mobile sidebar drawer ----------------
const sidebarEl = el('sidebar');
const sidebarBackdrop = el('sidebar-backdrop');
function openSidebar() {
  sidebarEl.classList.add('open');
  sidebarBackdrop.classList.add('open');
}
function closeSidebar() {
  sidebarEl.classList.remove('open');
  sidebarBackdrop.classList.remove('open');
}
el('menu-toggle').addEventListener('click', openSidebar);
sidebarBackdrop.addEventListener('click', closeSidebar);

// ---------------- auth ----------------
el('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = el('login-email').value.trim();
  const password = el('login-password').value;
  const errBox = el('login-error');
  errBox.textContent = '';
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    errBox.textContent = friendlyAuthError(err);
  }
});

el('guest-login-btn').addEventListener('click', async () => {
  const errBox = el('login-error');
  errBox.textContent = '';
  try {
    await signInAnonymously(auth);
  } catch (err) {
    errBox.textContent = "Couldn't continue as a guest right now — try again.";
  }
});

function friendlyAuthError(err) {
  const code = err.code || '';
  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) {
    return "That email or password doesn't match an account. Ask the admin to double-check your login.";
  }
  if (code.includes('too-many-requests')) return "Too many attempts — wait a bit and try again.";
  return "Couldn't log in. Try again in a moment.";
}

onAuthStateChanged(auth, (user) => {
  currentUser = user;
  isGuestUser = !!user && user.isAnonymous;
  isAdmin = !!user && !isGuestUser && ADMIN_EMAILS.includes(user.email);
  if (user) {
    loginScreen.classList.add('hidden');
    appShell.classList.remove('hidden');
    topbar.classList.remove('hidden');
    if (isGuestUser) {
      userChip.innerHTML = `
        <span class="email">👋 Guest</span>
        <button class="btn ghost small" id="logout-btn-2">Log out</button>
      `;
      el('logout-btn-2').addEventListener('click', () => signOut(auth));
    } else {
      userChip.innerHTML = `
        <span class="email">${escapeHtml(user.email)}${isAdmin ? ' · admin' : ''}</span>
        <button class="btn ghost small" id="account-btn">Account</button>
        <button class="btn ghost small" id="logout-btn-2">Log out</button>
      `;
      el('account-btn').addEventListener('click', openAccountPanel);
      el('logout-btn-2').addEventListener('click', () => signOut(auth));
    }
    addEntryBtn.classList.remove('hidden'); // visible to guests too, but clicks get intercepted
    suggestEntryBtn.classList.remove('hidden');
    initMapIfNeeded();
    subscribeData();
    if (!isGuestUser) ensureUserProfile(user);
  } else {
    loginScreen.classList.remove('hidden');
    appShell.classList.add('hidden');
    topbar.classList.add('hidden');
    closePanel();
  }
});

// ---------------- Firestore subscriptions ----------------
async function ensureUserProfile(user) {
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists() || !snap.data().clubPosition) {
      const position = CLUB_POSITIONS[Math.floor(Math.random() * CLUB_POSITIONS.length)];
      await setDoc(ref, { email: user.email, clubPosition: position }, { merge: true });
    } else {
      await setDoc(ref, { email: user.email }, { merge: true });
    }
  } catch (err) { /* non-critical, ignore */ }
}

function subscribeData() {
  onSnapshot(query(collection(db, 'restaurants'), orderBy('name')), (snap) => {
    restaurants = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderEntryList();
    renderMarkers();
    renderLeaderboard();
    refreshOpenPanel();
  });

  onSnapshot(collection(db, 'reviews'), (snap) => {
    reviews = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderEntryList();
    renderMarkers();
    renderLeaderboard();
    refreshOpenPanel();
  });

  onSnapshot(collection(db, 'users'), (snap) => {
    users = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderEntryList();
    renderMarkers();
    renderLeaderboard();
    refreshOpenPanel();
  });

  onSnapshot(collection(db, 'favorites'), (snap) => {
    favorites = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderEntryList();
    renderMarkers();
    refreshOpenPanel();
  });
}

function refreshOpenPanel() {
  if (panelMode === 'detail' && activeRestaurantId) updateDetailPanel(activeRestaurantId);
  if (panelMode === 'account') refreshAccountPanel();
  if (panelMode === 'user' && activeUserId) openUserProfilePanel(activeUserId);
}

function displayNameFor(userId, fallback) {
  const u = users.find(x => x.id === userId);
  return (u && u.displayName) ? u.displayName : (fallback || 'Someone');
}
function positionFor(userId) {
  const u = users.find(x => x.id === userId);
  return (u && u.clubPosition) || null;
}
function contributorKeyFor(r) {
  // Prefer the stored uid. For older entries saved before addedByUid existed,
  // resolve the same person via their email so they don't show up as a duplicate.
  if (r.addedByUid) return r.addedByUid;
  if (r.addedBy) {
    const match = users.find(u => u.email === r.addedBy);
    if (match) return match.id;
  }
  return r.addedBy || '';
}
function addedByName(r) {
  return displayNameFor(contributorKeyFor(r), r.suggestedByName || (r.addedBy ? r.addedBy.split('@')[0] : 'a member'));
}
function isFavorited(restaurantId) {
  if (!currentUser) return false;
  return favorites.some(f => f.userId === currentUser.uid && f.restaurantId === restaurantId);
}
async function toggleFavorite(restaurantId) {
  const favId = `${currentUser.uid}_${restaurantId}`;
  const ref = doc(db, 'favorites', favId);
  try {
    if (isFavorited(restaurantId)) {
      await deleteDoc(ref);
    } else {
      await setDoc(ref, { userId: currentUser.uid, restaurantId, createdAt: serverTimestamp() });
    }
  } catch (err) { /* non-critical */ }
}
function passesFilters(r) {
  if (filterOfficialOnly && !r.official) return false;
  if (filterSuggestedOnly && r.status !== 'suggested') return false;
  if (filterFavoritesOnly && !isFavorited(r.id)) return false;
  if (filterAddedBy) {
    if (contributorKeyFor(r) !== filterAddedBy) return false;
  }
  return true;
}
function renderAddedByFilterOptions() {
  const seen = new Map(); // key -> label
  restaurants.forEach(r => {
    const key = contributorKeyFor(r);
    if (!key) return;
    if (!seen.has(key)) seen.set(key, addedByName(r));
  });
  const current = filterAddedBySelect.value;
  filterAddedBySelect.innerHTML = `<option value="">All members</option>` +
    Array.from(seen.entries()).map(([key, label]) => `<option value="${escapeHtml(key)}">${escapeHtml(label)}</option>`).join('');
  if ([...seen.keys()].includes(current)) filterAddedBySelect.value = current;
}

// ---------------- helpers ----------------
function reviewsFor(restaurantId) {
  return reviews.filter(r => r.restaurantId === restaurantId);
}
// People rate three things: burger, sides/drinks and establishment. Those make three
// scores: burger, extras (the average of the other two) and total (the average of all three).
const BURGER_LABEL = 'Burger Only';
const EXTRAS_LABEL = 'Sides/Drink &amp; Establishment';
// Averages like 9.45 are stored a hair low, so plain toFixed(1) would show 9.4, not 9.5.
function oneDecimal(n) {
  return (Math.round((n + 1e-9) * 10) / 10).toFixed(1);
}
function calcScores({ burger, sides, establishment }) {
  return { burger, extras: (sides + establishment) / 2, total: (burger + sides + establishment) / 3 };
}
// Reviews from before the separate ratings only have an overall one, so that stands in.
function ratingsOf(rv) {
  return {
    burger: Number(rv.burgerRating ?? rv.rating),
    sides: Number(rv.sidesRating ?? rv.rating),
    establishment: Number(rv.establishmentRating ?? rv.rating)
  };
}
function averageScores(rs) {
  if (!rs.length) return null;
  const mean = (value) => rs.reduce((sum, rv) => sum + value(rv), 0) / rs.length;
  return {
    burger: mean(rv => ratingsOf(rv).burger),
    extras: mean(rv => calcScores(ratingsOf(rv)).extras),
    total: mean(rv => rv.rating)
  };
}
function averagesLineHtml({ burger, extras }) {
  return `<div class="breakdown"><div>${BURGER_LABEL} ${oneDecimal(burger)}</div><div>${EXTRAS_LABEL} ${oneDecimal(extras)}</div></div>`;
}
function reviewRatingsHtml(rv) {
  const { burger, sides, establishment } = ratingsOf(rv);
  return `<div class="breakdown">Burger ${burger.toFixed(1)} · Sides/Drinks ${sides.toFixed(1)} · Establishment ${establishment.toFixed(1)}</div>`;
}
function meterHtml(label, rating) {
  const pct = Math.max(0, Math.min(100, rating * 10));
  return `<div class="meter-label">${label}</div>
  <div class="meter-row">
    <div class="burger-meter" style="--pct:${pct}%"></div>
    <div class="meter-num">${oneDecimal(rating)}<span class="meter-max">/10</span></div>
  </div>`;
}
function allMetersHtml(scores) {
  return meterHtml(BURGER_LABEL, scores.burger) + meterHtml(EXTRAS_LABEL, scores.extras) + meterHtml('Total', scores.total);
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function sliderField(cat, label, value, disabled) {
  const v = (value ?? 5.0);
  return `
    <div class="field">
      <label>${label}</label>
      <div class="slider-row">
        <input type="range" min="1" max="10" step="0.1" value="${v}" data-cat="${cat}" class="burger-slider"${disabled ? ' disabled' : ''}>
        <span class="slider-num" data-cat="${cat}">${Number(v).toFixed(1)}</span>
      </div>
    </div>
  `;
}

// ---------------- sidebar list ----------------
function entryCardHtml(r) {
  const isSuggested = r.status === 'suggested';
  const avg = averageScores(reviewsFor(r.id));
  const count = reviewsFor(r.id).length;
  const fav = isFavorited(r.id);
  return `
    <div class="entry-card${isSuggested ? ' suggested' : ''}${r.id === activeRestaurantId ? ' active' : ''}" data-id="${r.id}">
      ${r.official ? '<img src="logo.png" alt="Official Burger Club location" class="official-badge" title="Official Burger Club location">' : ''}
      <h3>${fav ? '❤️ ' : ''}${escapeHtml(r.name)}</h3>
      <div class="addr">${escapeHtml(r.address || '')}</div>
      ${isSuggested
        ? `<div class="count-tag">Suggested by ${escapeHtml(addedByName(r))}</div>`
        : (avg ? (reviewsBurgerOnly ? meterHtml(BURGER_LABEL, avg.burger) : meterHtml('Total', avg.total) + averagesLineHtml(avg)) : '<div class="count-tag">No ratings yet</div>')}
      ${!isSuggested ? `<div class="entry-meta-row"><span class="count-tag">${count} review${count === 1 ? '' : 's'}</span></div>` : ''}
    </div>
  `;
}

function renderEntryList() {
  renderAddedByFilterOptions();

  if (!restaurants.length) {
    entryList.innerHTML = '';
    emptyState.classList.remove('hidden');
    return;
  }
  emptyState.classList.add('hidden');

  const filtered = restaurants.filter(passesFilters);
  const active = filtered.filter(r => r.status !== 'suggested');
  const suggested = filtered.filter(r => r.status === 'suggested');

  const activeHtml = active.length
    ? active.map(entryCardHtml).join('')
    : `<div class="count-tag section-empty">No places match these filters.</div>`;
  const suggestedHtml = suggested.length
    ? suggested.map(entryCardHtml).join('')
    : `<div class="count-tag section-empty">No suggestions match these filters.</div>`;

  entryList.innerHTML = `
    <div class="entry-section">
      <h3 class="entry-section-header reviews-header">Reviews</h3>
      ${activeHtml}
    </div>
    <div class="entry-section">
      <h3 class="entry-section-header tbt-header">Suggested Club Meeting Locations</h3>
      ${suggestedHtml}
    </div>
  `;

  entryList.querySelectorAll('.entry-card[data-id]').forEach(card => {
    card.addEventListener('click', () => {
      const id = card.dataset.id;
      openDetailPanel(id);
      focusMarker(id);
      closeSidebar();
    });
  });
}

// ---------------- leaderboard ----------------
function renderLeaderboard() {
  const ranked = restaurants
    .map(r => ({ r, avg: averageScores(reviewsFor(r.id))?.[leaderboardScore], count: reviewsFor(r.id).length }))
    .filter(x => x.avg !== undefined)
    .sort((a, b) => b.avg - a.avg);

  const restaurantsHtml = ranked.length ? ranked.map((x, i) => `
    <li class="lb-item" data-restaurant="${x.r.id}">
      <span class="lb-rank">${i + 1}</span>
      <div class="lb-main">
        <div class="lb-name">${escapeHtml(x.r.name)}</div>
        <div class="lb-sub">${x.count} review${x.count === 1 ? '' : 's'}</div>
      </div>
      <span class="lb-score">${oneDecimal(x.avg)}</span>
    </li>
  `).join('') : `<div class="count-tag lb-empty">No rated places yet.</div>`;

  const userStats = users.map(u => {
    const rs = reviews.filter(rv => rv.userId === u.id);
    const avg = averageScores(rs)?.[leaderboardScore];
    return { id: u.id, name: displayNameFor(u.id, u.email ? u.email.split('@')[0] : 'Someone'), count: rs.length, avg };
  }).filter(u => u.count > 0).sort((a, b) => b.count - a.count);

  const usersHtml = userStats.length ? userStats.map((u, i) => `
    <li class="lb-item" data-user="${u.id}">
      <span class="lb-rank">${i + 1}</span>
      <div class="lb-main">
        <div class="lb-name">${escapeHtml(u.name)}</div>
        <div class="lb-sub">${u.count} review${u.count === 1 ? '' : 's'} · Avg ${leaderboardScore} score ${oneDecimal(u.avg)}</div>
      </div>
    </li>
  `).join('') : `<div class="count-tag lb-empty">No reviews yet.</div>`;

  leaderboardLists.innerHTML = `
    <div class="lb-section">
      <h3 class="lb-heading">Top Burgers</h3>
      <ol class="lb-list">${restaurantsHtml}</ol>
    </div>
    <div class="lb-section">
      <h3 class="lb-heading">Club Leaderboard</h3>
      <ol class="lb-list">${usersHtml}</ol>
    </div>
  `;

  leaderboardLists.querySelectorAll('[data-restaurant]').forEach(li => {
    li.addEventListener('click', () => {
      const id = li.dataset.restaurant;
      openDetailPanel(id);
      focusMarker(id);
      closeSidebar();
    });
  });
  leaderboardLists.querySelectorAll('[data-user]').forEach(li => {
    li.addEventListener('click', () => {
      openUserProfilePanel(li.dataset.user);
      closeSidebar();
    });
  });
}

// ---------------- panel: user profile ----------------
function openUserProfilePanel(userId) {
  setOfficialStamp(false);
  activeRestaurantId = null;
  activeUserId = userId;
  panelMode = 'user';
  const u = users.find(x => x.id === userId);
  const name = displayNameFor(userId, u && u.email ? u.email.split('@')[0] : 'Someone');
  const position = (u && u.clubPosition) || 'Member';
  const myReviews = reviews.filter(rv => rv.userId === userId);
  const avg = averageScores(myReviews);

  panelBody.innerHTML = `
    <div class="panel-wrap">
      <button class="close-x" id="panel-close">&times;</button>
      <h2>${escapeHtml(name)}</h2>
      <div class="sub">${escapeHtml(position)}</div>

      <div class="burger-score-box">
        <div>
          <div class="bs-label">Average total</div>
          <div class="bs-value">${avg ? `${oneDecimal(avg.total)}<span class="meter-max">/10</span>` : '—'}</div>
          ${avg ? averagesLineHtml(avg) : ''}
        </div>
        <div class="bs-count">${myReviews.length} review${myReviews.length === 1 ? '' : 's'}</div>
      </div>

      <hr style="border:none;border-top:1px dashed var(--line);margin:18px 0;">

      <div class="review-list">
        ${myReviews.length ? myReviews.map(rv => {
          const restaurant = restaurants.find(r => r.id === rv.restaurantId);
          return `
            <div class="review-item">
              <div class="who">
                <span class="who-name">${escapeHtml(restaurant ? restaurant.name : 'Unknown place')}</span>
                <span>${rv.rating.toFixed(1)}/10</span>
              </div>
              ${reviewRatingsHtml(rv)}
              ${rv.comment ? `<div class="comment">${escapeHtml(rv.comment)}</div>` : ''}
            </div>
          `;
        }).join('') : `<div class="count-tag">No reviews yet.</div>`}
      </div>
    </div>
  `;
  panelOverlay.classList.add('open');
  el('panel-close').addEventListener('click', closePanel);
}

// ---------------- map ----------------
async function initMapIfNeeded() {
  if (map || mapLoading) return;
  mapLoading = true;
  try {
    const maps = await loadGoogleMaps();
    const [{ Map: GoogleMap, InfoWindow }, { AdvancedMarkerElement }] = await Promise.all([
      maps.importLibrary('maps'), maps.importLibrary('marker')
    ]);
    AdvancedMarker = AdvancedMarkerElement;
    infoWindow = new InfoWindow();
    infoWindow.addListener('closeclick', () => { infoRestaurantId = null; });
    map = new GoogleMap(el('map'), {
      center: { lat: 40.7128, lng: -74.0060 },
      zoom: 12,
      mapId: GOOGLE_MAP_ID,
      gestureHandling: 'greedy', // one-finger drag and plain scroll-to-zoom
      mapTypeControl: false,     // Map / Satellite switch
      streetViewControl: false,  // Street View person
      cameraControl: false       // round button with the move and zoom arrows
    });
    renderMarkers(); // the places may have arrived before the map did
  } catch (err) {
    console.error(err);
    showMapError(err.message);
  } finally {
    mapLoading = false;
  }
}

function showMapError(message) {
  el('map-error').textContent = message;
  el('map-error').classList.remove('hidden');
}

// Google calls this by name when it rejects the API key.
window.gm_authFailure = () => {
  mapRejected = true;
  showMapError('Google Maps rejected the API key. The browser console (F12) shows the exact reason.');
};

function burgerPin() {
  const pin = document.createElement('div');
  pin.className = 'burger-pin-wrap';
  pin.innerHTML = '<div class="burger-pin"><span>🍔</span></div>';
  return pin;
}

function openInfoWindow(id) {
  const r = restaurants.find(x => x.id === id);
  if (!r || !markers.has(id)) return;
  infoRestaurantId = id;
  infoWindow.setContent(`<div class="popup">${buildPopupHtml(r)}</div>`);
  infoWindow.open({ map, anchor: markers.get(id), shouldFocus: false });
}

function focusMarker(id) {
  if (!map || mapRejected || !markers.has(id)) return;
  map.setZoom(15);
  map.panTo(markers.get(id).position);
  openInfoWindow(id);
}

function renderMarkers() {
  if (!map || mapRejected) return;
  const seen = new Set();
  restaurants.forEach(r => {
    if (typeof r.lat !== 'number' || typeof r.lng !== 'number') return;
    if (!passesFilters(r)) return; // filtered out — don't show this pin
    seen.add(r.id);
    let m = markers.get(r.id);
    if (!m) {
      m = new AdvancedMarker({ map, content: burgerPin(), gmpClickable: true });
      m.addEventListener('gmp-click', () => {
        openInfoWindow(r.id);
        openDetailPanel(r.id);
      });
      markers.set(r.id, m);
    }
    m.position = { lat: r.lat, lng: r.lng };
    m.title = r.name || '';
    m.content.firstElementChild.classList.toggle('suggested', r.status === 'suggested');
    if (infoRestaurantId === r.id) infoWindow.setContent(`<div class="popup">${buildPopupHtml(r)}</div>`);
  });
  // remove stale/filtered-out markers
  for (const [id, m] of markers.entries()) {
    if (seen.has(id)) continue;
    if (infoRestaurantId === id) { infoWindow.close(); infoRestaurantId = null; }
    m.map = null;
    markers.delete(id);
  }
}

function buildPopupHtml(r) {
  if (r.status === 'suggested') {
    return `
      <div class="popup-title">${r.official ? '⭐ ' : ''}${escapeHtml(r.name)}</div>
      <div class="popup-addr">${escapeHtml(r.address || '')}</div>
      <div class="popup-suggested-tag">🔵 Suggested by ${escapeHtml(addedByName(r))}</div>
    `;
  }
  const rs = reviewsFor(r.id);
  const avg = averageScores(rs);
  const rowsHtml = rs.length
    ? rs.map(rv => `<div class="popup-review-row">
        <span>${escapeHtml(displayNameFor(rv.userId, rv.userName))}</span>
        <span>${rv.rating.toFixed(1)}/10</span>
      </div>`).join('')
    : `<div class="popup-review-row"><span>No reviews yet</span></div>`;
  return `
    <div class="popup-title">${r.official ? '⭐ ' : ''}${escapeHtml(r.name)}</div>
    <div class="popup-addr">${escapeHtml(r.address || '')}</div>
    <div class="popup-addedby">Added by ${escapeHtml(addedByName(r))}</div>
    ${avg ? meterHtml('Total', avg.total) + averagesLineHtml(avg) : ''}
    <div class="popup-reviews">${rowsHtml}</div>
  `;
}

// ---------------- panel: detail + review form ----------------
function openDetailPanel(restaurantId) {
  activeRestaurantId = restaurantId;
  activeUserId = null;
  panelMode = 'detail';
  renderDetailPanel(restaurantId);
  panelOverlay.classList.add('open');
  renderEntryList();
}

function setOfficialStamp(show) {
  el('official-stamp').classList.toggle('hidden', !show);
}

function closePanel() {
  panelOverlay.classList.remove('open');
  activeRestaurantId = null;
  activeUserId = null;
  panelMode = null;
  setOfficialStamp(false);
}
el('panel-overlay').addEventListener('click', (e) => {
  if (e.target === panelOverlay) closePanel();
});

function renderSuggestionPanel(r, restaurantId) {
  setOfficialStamp(false);
  const fav = isFavorited(restaurantId);
  panelBody.innerHTML = `
    <div class="panel-wrap">
      <button class="close-x" id="panel-close">&times;</button>
      <h2>${r.official ? '⭐ ' : ''}${escapeHtml(r.name)}</h2>
      <div class="sub">${escapeHtml(r.address || '')}</div>
      <button class="fav-btn${fav ? ' active' : ''}" id="fav-toggle-btn" title="${fav ? 'Remove from favorites' : 'Add to favorites'}">${fav ? '❤️ Favorited' : '🤍 Favorite'}</button>
      <div class="suggestion-tag" style="margin-top:10px;">🔵 Suggested by ${escapeHtml(addedByName(r))}</div>
      ${r.notes ? `<div class="comment" style="margin-top:10px;">${escapeHtml(r.notes)}</div>` : ''}
      <p class="count-tag" style="margin:16px 0;">This place hasn't been added for reviews yet.</p>
      ${isAdmin ? `
        <div class="panel-actions">
          <button class="btn" id="promote-btn">Add to Places</button>
          <button class="btn red small" id="remove-suggestion-btn">Remove</button>
        </div>
      ` : ''}
      <div class="error-msg" id="suggestion-error"></div>
    </div>
  `;
  panelOverlay.classList.add('open');
  el('panel-close').addEventListener('click', closePanel);
  el('fav-toggle-btn').addEventListener('click', () => { if (isGuestUser) { showGuestRestrictedNotice(); return; } toggleFavorite(restaurantId); });

  if (isAdmin) {
    el('promote-btn').addEventListener('click', async () => {
      const errBox = el('suggestion-error');
      errBox.textContent = '';
      try {
        await updateDoc(doc(db, 'restaurants', restaurantId), { status: 'active', promotedAt: serverTimestamp() });
        // refreshOpenPanel will re-render this same panel as a full review view automatically.
      } catch (err) {
        errBox.textContent = "Couldn't add it — try again.";
      }
    });
    el('remove-suggestion-btn').addEventListener('click', async () => {
      if (!confirm(`Remove the suggestion "${r.name}"?`)) return;
      await deleteDoc(doc(db, 'restaurants', restaurantId));
      closePanel();
    });
  }
}

// The review form in the open detail panel. Other members' saves arrive live, so
// this tracks what the form was filled from and whether it has unsaved changes.
let reviewForm = null; // {restaurantId, ratings, loadedFrom, edits}

function myReviewFor(restaurantId) {
  return reviewsFor(restaurantId).find(rv => rv.userId === currentUser?.uid);
}
function reviewFingerprint(rv) {
  return rv ? JSON.stringify([rv.burgerRating, rv.sidesRating, rv.establishmentRating, rv.comment || '']) : '';
}

// Draws the whole panel, including a fresh review form.
function renderDetailPanel(restaurantId) {
  reviewForm = null;
  const r = restaurants.find(x => x.id === restaurantId);
  if (!r) { closePanel(); return; }
  if (r.status === 'suggested') { renderSuggestionPanel(r, restaurantId); return; }
  const myReview = myReviewFor(restaurantId);

  panelBody.innerHTML = `
    <div class="panel-wrap">
      <button class="close-x" id="panel-close">&times;</button>
      <div id="detail-head"></div>
      <div id="detail-reviews"></div>

      <hr style="border:none;border-top:1px dashed var(--line);margin:18px 0;">

      <div id="review-form">
        ${sliderField('burger', 'Burger', myReview?.burgerRating, isGuestUser)}
        ${sliderField('sides', 'Sides / Drinks', myReview?.sidesRating, isGuestUser)}
        ${sliderField('establishment', 'Establishment', myReview?.establishmentRating, isGuestUser)}
        <div class="form-scores">
          <div><span>${BURGER_LABEL}</span><span class="slider-num" id="form-burger"></span></div>
          <div><span>${EXTRAS_LABEL}</span><span class="slider-num" id="form-extras"></span></div>
          <div class="form-total"><span>Total</span><span class="slider-num" id="form-total"></span></div>
        </div>

        <div class="field">
          <label>Notes (optional)</label>
          <textarea id="review-comment" placeholder="What'd you get, how was it..."${isGuestUser ? ' disabled' : ''}>${escapeHtml(myReview?.comment || '')}</textarea>
        </div>
      </div>
      <div class="panel-actions">
        <button class="btn" id="save-review-btn"></button>
        <button class="btn red small" id="delete-review-btn">Delete</button>
        ${isAdmin ? '<button class="btn ghost-panel small" id="delete-entry-btn" title="Remove this place entirely">Remove place</button>' : ''}
      </div>
      <div class="error-msg" id="review-error"></div>
    </div>
  `;

  reviewForm = {
    restaurantId,
    ratings: {
      burger: myReview?.burgerRating ?? 5.0,
      sides: myReview?.sidesRating ?? 5.0,
      establishment: myReview?.establishmentRating ?? 5.0
    },
    loadedFrom: reviewFingerprint(myReview),
    edits: 0
  };
  const form = reviewForm;

  el('panel-close').addEventListener('click', closePanel);
  el('review-form').addEventListener('input', () => { form.edits++; });

  const showScores = () => {
    const scores = calcScores(form.ratings);
    ['burger', 'extras', 'total'].forEach(key => { el(`form-${key}`).textContent = oneDecimal(scores[key]); });
  };
  showScores();
  ['burger', 'sides', 'establishment'].forEach(cat => {
    const input = document.querySelector(`input[data-cat="${cat}"]`);
    const readout = document.querySelector(`.slider-num[data-cat="${cat}"]`);
    input.addEventListener('input', () => {
      const val = parseFloat(input.value);
      form.ratings[cat] = val;
      readout.textContent = val.toFixed(1);
      showScores();
    });
  });

  el('save-review-btn').addEventListener('click', () => saveReview(form));

  el('delete-review-btn').addEventListener('click', async () => {
    form.edits = 0; // the form resets once the review is gone
    await deleteDoc(doc(db, 'reviews', `${restaurantId}_${currentUser.uid}`));
  });

  el('delete-entry-btn')?.addEventListener('click', async () => {
    const name = restaurants.find(x => x.id === restaurantId)?.name || 'this place';
    if (!confirm(`Remove "${name}" and all its reviews? This can't be undone.`)) return;
    const btn = el('delete-entry-btn');
    const errBox = el('review-error');
    btn.disabled = true;
    btn.textContent = 'Removing...';
    try {
      await Promise.all(reviewsFor(restaurantId).map(rv => deleteDoc(doc(db, 'reviews', rv.id))));
      await deleteDoc(doc(db, 'restaurants', restaurantId));
      closePanel();
    } catch (err) {
      errBox.textContent = "Couldn't remove this place — check your connection and try again.";
      btn.disabled = false;
      btn.textContent = 'Remove place';
    }
  });

  renderDetailHead(r);
  renderDetailReviews(r);
}

// Called when anyone's data changes. Leaves the review form alone, so nobody
// loses what they're writing when someone else saves.
function updateDetailPanel(restaurantId) {
  const r = restaurants.find(x => x.id === restaurantId);
  const formIsOpen = reviewForm?.restaurantId === restaurantId && el('review-form');
  const savedElsewhere = formIsOpen && !reviewForm.edits
    && reviewForm.loadedFrom !== reviewFingerprint(myReviewFor(restaurantId));
  if (!r || r.status === 'suggested' || !formIsOpen || savedElsewhere) {
    renderDetailPanel(restaurantId);
    return;
  }
  // Keep the form at the same spot on screen as the list above it grows.
  const before = el('review-form').getBoundingClientRect().top;
  if (!el('name-edit-row')) renderDetailHead(r);
  renderDetailReviews(r);
  panelBody.scrollTop += el('review-form').getBoundingClientRect().top - before;
}

function renderDetailHead(r) {
  const fav = isFavorited(r.id);
  setOfficialStamp(!!r.official);
  el('detail-head').innerHTML = `
    <h2 id="name-display">${r.official ? '⭐ ' : ''}${escapeHtml(r.name)}${isAdmin ? ' <button class="edit-name-btn" id="edit-name-btn" title="Edit name">✏️</button>' : ''}</h2>
    <div class="sub">${escapeHtml(r.address || '')} · Added by ${escapeHtml(addedByName(r))}</div>
    <div class="detail-toolbar">
      <button class="fav-btn${fav ? ' active' : ''}" id="fav-toggle-btn" title="${fav ? 'Remove from favorites' : 'Add to favorites'}">${fav ? '❤️ Favorited' : '🤍 Favorite'}</button>
      ${isAdmin ? `<button class="official-toggle-btn${r.official ? ' active' : ''}" id="official-toggle-btn">${r.official ? '⭐ Official' : '☆ Mark Official'}</button>` : ''}
    </div>
  `;

  el('fav-toggle-btn').addEventListener('click', () => { if (isGuestUser) { showGuestRestrictedNotice(); return; } toggleFavorite(r.id); });

  el('official-toggle-btn')?.addEventListener('click', async () => {
    try {
      await updateDoc(doc(db, 'restaurants', r.id), { official: !r.official });
    } catch (err) { /* non-critical */ }
  });

  el('edit-name-btn')?.addEventListener('click', () => {
    el('name-display').outerHTML = `
      <div class="name-edit-row" id="name-edit-row">
        <input type="text" id="edit-name-input" value="${escapeHtml(r.name)}">
        <button class="btn small" id="save-name-btn">Save</button>
        <button class="btn ghost-panel small" id="cancel-name-btn">Cancel</button>
      </div>
    `;
    el('edit-name-input').focus();
    el('edit-name-input').select();
    const finish = () => renderDetailHead(restaurants.find(x => x.id === r.id) || r);
    el('cancel-name-btn').addEventListener('click', finish);
    el('save-name-btn').addEventListener('click', async () => {
      const newName = el('edit-name-input').value.trim();
      if (!newName) return;
      await updateDoc(doc(db, 'restaurants', r.id), { name: newName });
      if (activeRestaurantId === r.id && el('name-edit-row')) finish();
    });
    el('edit-name-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') el('save-name-btn').click();
      if (e.key === 'Escape') finish();
    });
  });
}

function renderDetailReviews(r) {
  const rs = reviewsFor(r.id);
  const avg = averageScores(rs);
  const hasMyReview = !!myReviewFor(r.id);
  el('detail-reviews').innerHTML = `
    ${avg ? allMetersHtml(avg) : '<div class="count-tag">No ratings yet — be the first</div>'}
    <div class="review-list">
      ${rs.map(rv => `
        <div class="review-item">
          <div class="who">
            <span class="who-name">${escapeHtml(displayNameFor(rv.userId, rv.userName))}${positionFor(rv.userId) ? ` <span class="who-badge">${escapeHtml(positionFor(rv.userId))}</span>` : ''}</span>
            <span>${rv.rating.toFixed(1)}/10</span>
          </div>
          ${reviewRatingsHtml(rv)}
          ${rv.comment ? `<div class="comment">${escapeHtml(rv.comment)}</div>` : ''}
        </div>
      `).join('')}
    </div>
  `;
  el('save-review-btn').textContent = hasMyReview ? 'Update your review' : 'Save your review';
  el('delete-review-btn').classList.toggle('hidden', !hasMyReview);
}

async function saveReview(form) {
  if (isGuestUser) { showGuestRestrictedNotice(); return; }
  const { restaurantId, ratings } = form;
  const errBox = el('review-error');
  errBox.textContent = '';
  const editsAtSave = form.edits;
  const review = {
    restaurantId,
    userId: currentUser.uid,
    userName: displayNameFor(currentUser.uid, currentUser.email.split('@')[0]),
    burgerRating: ratings.burger,
    sidesRating: ratings.sides,
    establishmentRating: ratings.establishment,
    rating: Number(oneDecimal(calcScores(ratings).total)),
    comment: el('review-comment').value.trim(),
    updatedAt: serverTimestamp()
  };
  form.edits++; // protect the form until the save is confirmed
  try {
    await setDoc(doc(db, 'reviews', `${restaurantId}_${currentUser.uid}`), review);
    form.loadedFrom = reviewFingerprint(review);
    if (form.edits === editsAtSave + 1) form.edits = 0; // nothing typed since
  } catch (err) {
    errBox.textContent = "Couldn't save — check your connection and try again.";
  }
}

// ---------------- panel: add / suggest a place ----------------
let selectedPlace = null; // {lat, lng, placeId} set once a suggestion is picked
let searchDebounceId = null;
let searchRequestSeq = 0;
let placeFormMode = 'add'; // 'add' (admin, goes straight to Reviews) | 'suggest' (member, goes to To Be Tested)

function openPlaceFormPanel(mode, prefill) {
  setOfficialStamp(false);
  activeRestaurantId = null;
  activeUserId = null;
  panelMode = 'placeform';
  placeFormMode = mode;
  selectedPlace = (prefill && prefill.selectedPlace) || null;
  const isSuggest = mode === 'suggest';
  panelBody.innerHTML = `
    <div class="panel-wrap">
      <button class="close-x" id="panel-close">&times;</button>
      <h2>${isSuggest ? 'Suggest Club Meeting Location' : 'Add a place'}</h2>
      <div class="sub">${isSuggest ? "Know a great spot for our next meetup? Search for it and pick it from the list." : "Search for it and pick it from the list."}</div>
      <div class="field">
        <label for="place-search">Search</label>
        <input type="text" id="place-search" placeholder="Burger spot or address" autocomplete="off" value="${escapeHtml((prefill && prefill.search) || '')}">
        <div id="place-suggestions" class="suggestions hidden"></div>
      </div>
      <div id="place-details"${selectedPlace ? '' : ' class="hidden"'}>
        <div class="field">
          <label for="new-name">Name</label>
          <input type="text" id="new-name" value="${escapeHtml((prefill && prefill.name) || '')}">
        </div>
        <div class="field">
          <label for="new-address">Address</label>
          <input type="text" id="new-address" readonly value="${escapeHtml((prefill && prefill.address) || '')}">
        </div>
        ${isSuggest ? `
          <div class="field">
            <label for="new-notes">Notes (optional)</label>
            <textarea id="new-notes" placeholder="Why here? Good for groups, happy hour, etc.">${escapeHtml((prefill && prefill.notes) || '')}</textarea>
          </div>
        ` : ''}
        <div class="panel-actions">
          <button class="btn" id="save-place-btn">${isSuggest ? 'Submit Location' : 'Save place'}</button>
        </div>
      </div>
      <div class="error-msg" id="add-error"></div>
    </div>
  `;
  panelOverlay.classList.add('open');
  el('panel-close').addEventListener('click', closePanel);
  el('save-place-btn').addEventListener('click', handleAddEntry);

  const searchInput = el('place-search');
  const suggestionsBox = el('place-suggestions');

  searchInput.addEventListener('input', () => {
    selectedPlace = null;
    el('place-details').classList.add('hidden');
    el('add-error').textContent = '';
    searchRequestSeq++; // ignore results still on their way for the old text
    const q = searchInput.value.trim();
    clearTimeout(searchDebounceId);
    if (q.length < 3) {
      suggestionsBox.classList.add('hidden');
      suggestionsBox.innerHTML = '';
      return;
    }
    searchDebounceId = setTimeout(() => runPlaceSearch(q, suggestionsBox), 350);
  });

  document.addEventListener('click', (e) => {
    if (!suggestionsBox.contains(e.target) && e.target !== searchInput) {
      suggestionsBox.classList.add('hidden');
    }
  });
}

addEntryBtn.addEventListener('click', () => {
  if (isGuestUser) { showGuestRestrictedNotice(); return; }
  openPlaceFormPanel('add');
});
suggestEntryBtn.addEventListener('click', () => {
  if (isGuestUser) { showGuestRestrictedNotice(); return; }
  openPlaceFormPanel('suggest');
});

async function runPlaceSearch(q, suggestionsBox) {
  const seq = ++searchRequestSeq;
  try {
    const places = await searchPlaces(q);
    if (seq !== searchRequestSeq) return; // a newer search superseded this one
    if (!places.length) {
      suggestionsBox.innerHTML = `<div class="suggestion-item muted">No matches in the NYC area. Check the spelling, or try the street address.</div>`;
      suggestionsBox.classList.remove('hidden');
      return;
    }
    suggestionsBox.innerHTML = places.map((p, i) => `<button type="button" class="suggestion-item" data-idx="${i}">
        <div class="s-name">${escapeHtml(p.name)}</div>
        <div class="s-addr">${escapeHtml(p.address)}</div>
      </button>`).join('');
    suggestionsBox.classList.remove('hidden');
    suggestionsBox.querySelectorAll('.suggestion-item[data-idx]').forEach(btn => {
      btn.addEventListener('click', () => pickPlace(places[Number(btn.dataset.idx)], suggestionsBox));
    });
  } catch (err) {
    console.error(err);
    if (seq !== searchRequestSeq) return;
    suggestionsBox.innerHTML = `<div class="suggestion-item muted">Search isn't working right now. Try again in a moment.</div>`;
    suggestionsBox.classList.remove('hidden');
  }
}

async function pickPlace(place, suggestionsBox) {
  const seq = ++searchRequestSeq;
  const searchInput = el('place-search');
  const errBox = el('add-error');
  searchInput.value = place.name;
  errBox.textContent = '';
  suggestionsBox.classList.add('hidden');
  try {
    const { address, ...location } = await place.getDetails();
    if (seq !== searchRequestSeq || !searchInput.isConnected) return; // moved on to another search or closed the form
    selectedPlace = location;
    el('new-name').value = place.name;
    el('new-address').value = address || place.address;
    el('place-details').classList.remove('hidden');
  } catch (err) {
    console.error(err);
    if (seq !== searchRequestSeq || !searchInput.isConnected) return;
    errBox.textContent = "Couldn't load that place — search for it again.";
  }
}

async function handleAddEntry() {
  const isSuggest = placeFormMode === 'suggest';
  const name = el('new-name').value.trim();
  const address = el('new-address').value.trim();
  const notes = isSuggest ? (el('new-notes')?.value.trim() || '') : '';
  const errBox = el('add-error');
  errBox.textContent = '';
  if (!selectedPlace) { errBox.textContent = 'Search for a place and pick it from the list first.'; return; }
  if (!name) { errBox.textContent = 'Give the place a name.'; return; }

  // Duplicate check against everything already on the list (reviewed or suggested).
  const nameKey = name.trim().toLowerCase();
  const addrKey = address.trim().toLowerCase();
  const isDuplicate = restaurants.some(r =>
    (r.address && r.address.trim().toLowerCase() === addrKey) ||
    (r.name && r.name.trim().toLowerCase() === nameKey)
  );
  if (isDuplicate) {
    showDuplicateNotice(placeFormMode, { name, address, notes, search: el('place-search').value, selectedPlace });
    return;
  }

  const btn = el('save-place-btn');
  btn.disabled = true;

  try {
    const payload = {
      name,
      address,
      lat: selectedPlace.lat,
      lng: selectedPlace.lng,
      placeId: selectedPlace.placeId,
      addedBy: currentUser.email,
      addedByUid: currentUser.uid,
      createdAt: serverTimestamp()
    };
    if (isSuggest) {
      payload.status = 'suggested';
      payload.suggestedByName = displayNameFor(currentUser.uid, currentUser.email.split('@')[0]);
      payload.notes = notes;
    } else {
      payload.status = 'active';
    }
    await addDoc(collection(db, 'restaurants'), payload);
    closePanel();
  } catch (err) {
    console.error(err);
    errBox.textContent = "Something went wrong saving that place. Try again.";
    btn.disabled = false;
  }
}

function showGuestRestrictedNotice() {
  setOfficialStamp(false);
  panelOverlay.classList.add('open');
  panelBody.innerHTML = `
    <div class="panel-wrap duplicate-notice">
      <button class="close-x" id="panel-close">&times;</button>
      <img src="logo.png" alt="Burger Club logo" class="duplicate-logo">
      <p class="duplicate-text">The Burger Board has restricted this feature to club members, please reach out to your admin to apply.</p>
      <button class="btn" id="guest-notice-ok-btn">Got it</button>
    </div>
  `;
  el('panel-close').addEventListener('click', closePanel);
  el('guest-notice-ok-btn').addEventListener('click', closePanel);
}

function showDuplicateNotice(mode, prefill) {
  setOfficialStamp(false);
  panelBody.innerHTML = `
    <div class="panel-wrap duplicate-notice">
      <button class="close-x" id="panel-close">&times;</button>
      <img src="logo.png" alt="Burger Club logo" class="duplicate-logo">
      <p class="duplicate-text">Good looks, we got that on the list already!</p>
      <button class="btn" id="duplicate-back-btn">Back to the form</button>
    </div>
  `;
  el('panel-close').addEventListener('click', closePanel);
  el('duplicate-back-btn').addEventListener('click', () => openPlaceFormPanel(mode, prefill));
}

// ---------------- panel: account ----------------
// Redraws the account panel, keeping a display name that's still being typed.
function refreshAccountPanel() {
  const old = el('display-name-input');
  const typed = old && old.value !== old.defaultValue ? old.value : null;
  const focused = old && document.activeElement === old;
  const caret = focused ? [old.selectionStart, old.selectionEnd] : null;
  const scroll = panelBody.scrollTop;
  openAccountPanel();
  const input = el('display-name-input');
  if (typed !== null) input.value = typed;
  if (focused) {
    input.focus({ preventScroll: true });
    input.setSelectionRange(...caret);
  }
  panelBody.scrollTop = scroll;
}

function openAccountPanel() {
  setOfficialStamp(false);
  activeRestaurantId = null;
  panelMode = 'account';
  const me = users.find(u => u.id === currentUser.uid);
  const myName = (me && me.displayName) || currentUser.email.split('@')[0];
  const myReviews = reviews.filter(rv => rv.userId === currentUser.uid);
  const myFavorites = favorites
    .filter(f => f.userId === currentUser.uid)
    .map(f => restaurants.find(r => r.id === f.restaurantId))
    .filter(Boolean);

  panelBody.innerHTML = `
    <div class="panel-wrap">
      <button class="close-x" id="panel-close">&times;</button>
      <h2>Your account</h2>
      <div class="sub">${escapeHtml(currentUser.email)}</div>

      <div class="club-position">
        <div class="cp-text">
          <span class="cp-label">Club Position</span>
          <span class="cp-value" id="cp-value">${escapeHtml((me && me.clubPosition) || 'Member')}</span>
        </div>
        <button class="btn small" id="reroll-position-btn" title="Get a new random title">🎲 Re-roll</button>
      </div>

      <div class="field">
        <label>Display name</label>
        <input type="text" id="display-name-input" value="${escapeHtml(myName)}">
      </div>
      <button class="btn small" id="save-display-name-btn">Save name</button>
      <div class="error-msg" id="account-error"></div>

      <hr style="border:none;border-top:1px dashed var(--line);margin:18px 0;">

      <div class="sub" style="margin-bottom:8px;">Favorited spots (${myFavorites.length})</div>
      <div class="review-list">
        ${myFavorites.length ? myFavorites.map(r => `
          <div class="review-item fav-item" data-fav-goto="${r.id}">
            <div class="who">
              <span class="who-name">${r.official ? '⭐ ' : ''}❤️ ${escapeHtml(r.name)}</span>
            </div>
            <div class="breakdown">${escapeHtml(r.address || '')}</div>
          </div>
        `).join('') : `<div class="count-tag">No favorites yet — tap 🤍 on any place to save it here.</div>`}
      </div>

      <hr style="border:none;border-top:1px dashed var(--line);margin:18px 0;">

      <div class="sub" style="margin-bottom:8px;">Your reviews (${myReviews.length})</div>
      <div class="review-list">
        ${myReviews.length ? myReviews.map(rv => {
          const restaurant = restaurants.find(r => r.id === rv.restaurantId);
          return `
            <div class="review-item">
              <div class="who">
                <span>${escapeHtml(restaurant ? restaurant.name : 'Unknown place')}</span>
                <span>${rv.rating.toFixed(1)}/10</span>
              </div>
              ${reviewRatingsHtml(rv)}
              ${rv.comment ? `<div class="comment">${escapeHtml(rv.comment)}</div>` : ''}
              <div class="my-review-actions">
                <button class="btn ghost-panel small" data-goto="${rv.restaurantId}">Edit</button>
                <button class="btn red small" data-del="${rv.id}">Delete</button>
              </div>
            </div>
          `;
        }).join('') : `<div class="count-tag">You haven't reviewed anywhere yet.</div>`}
      </div>
    </div>
  `;
  panelOverlay.classList.add('open');

  el('panel-close').addEventListener('click', closePanel);

  el('reroll-position-btn').addEventListener('click', async () => {
    const current = (me && me.clubPosition) || null;
    let next = current;
    while (next === current) {
      next = CLUB_POSITIONS[Math.floor(Math.random() * CLUB_POSITIONS.length)];
    }
    el('cp-value').textContent = next;
    try {
      await setDoc(doc(db, 'users', currentUser.uid), { clubPosition: next }, { merge: true });
    } catch (err) { /* non-critical */ }
  });

  el('save-display-name-btn').addEventListener('click', async () => {
    const errBox = el('account-error');
    errBox.textContent = '';
    const newName = el('display-name-input').value.trim();
    if (!newName) { errBox.textContent = 'Enter a name.'; return; }
    try {
      await setDoc(doc(db, 'users', currentUser.uid), { displayName: newName, email: currentUser.email }, { merge: true });
    } catch (err) {
      errBox.textContent = "Couldn't save — try again.";
    }
  });

  panelBody.querySelectorAll('[data-goto]').forEach(btn => {
    btn.addEventListener('click', () => openDetailPanel(btn.dataset.goto));
  });
  panelBody.querySelectorAll('[data-del]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this review?')) return;
      await deleteDoc(doc(db, 'reviews', btn.dataset.del));
    });
  });
  panelBody.querySelectorAll('[data-fav-goto]').forEach(item => {
    item.addEventListener('click', () => {
      const id = item.dataset.favGoto;
      openDetailPanel(id);
      focusMarker(id);
      closeSidebar();
    });
  });
}
