const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p/w342';
const MAX_SAVED_LISTS = 20;
const MAX_SAVED_FILMS = 10000;
const MAX_SAVED_MOVIES = 800;
const SHARED_LISTS_KEY = 'letterboxd_lists_v1';
const LIST_CACHE_REVISION_KEY = 'letterboxd_list_cache_revision';
const LIST_CACHE_REVISION = '2026-12-30-1';

let moviesData = [];
let activeUsername = '';
let userState = createEmptyState();
let countries = [{ iso_3166_1: 'AR', name: 'Argentina' }];
let countryNames = new Map([['AR', 'Argentina']]);
let originCountryNames = new Map();
let languageNames = new Map();
let genreStates = new Map();
let originStates = new Map();
let languageStates = new Map();
let selectedProviders = new Set();

document.addEventListener('DOMContentLoaded', () => {
  const savedUsername = localStorage.getItem('lboxd_username');
  if (savedUsername) {
    document.getElementById('usernameInput').value = savedUsername;
    activateUser(savedUsername);
  } else {
    const sharedState = loadSharedLists(createEmptyState());
    userState.lists = sharedState.lists;
    userState.selectedListSlugs = sharedState.selectedListSlugs;
    userState.movies = sharedState.movies;
    userState.movieCacheKey = sharedState.movieCacheKey;
    renderListSources();
    showCachedSelection();
    renderMovies();
  }

  document.getElementById('loadBtn').addEventListener('click', () => loadWatchlist(false));
  document.getElementById('refreshBtn').addEventListener('click', refreshEverything);
  document.getElementById('addListBtn').addEventListener('click', addListUrl);
  document.getElementById('includeWatchlist').addEventListener('change', async (event) => {
    const shouldIncludeWatchlist = event.target.checked;
    if (shouldIncludeWatchlist) {
      const username = ensureActiveUser();
      if (!username) {
        event.target.checked = false;
        return;
      }
    }

    event.target.checked = shouldIncludeWatchlist;
    userState.includeWatchlist = shouldIncludeWatchlist;
    saveUserState();
    if (!shouldIncludeWatchlist) {
      showCachedSelection();
    } else if (userState.watchlist && Array.isArray(userState.watchlist.films)) {
      await updateCombinedMovies();
    } else {
      await loadWatchlist(false);
    }
  });
  document.getElementById('scrapeBtn').addEventListener('click', () => loadSelectedLists(false));
  document.getElementById('refreshListsBtn').addEventListener('click', () => loadSelectedLists(true));
  document.getElementById('usernameInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') loadWatchlist(false);
  });
  document.getElementById('manualListUrl').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') addListUrl();
  });

  document.getElementById('releaseCountry').addEventListener('change', (event) => {
    localStorage.setItem('tmdb_release_country', event.target.value);
    renderFilterOptions();
    renderMovies();
  });
  document.getElementById('maxRuntime').addEventListener('input', () => {
    renderRuntimeLabel();
    renderMovies();
  });
  document.getElementById('releasedDigital').addEventListener('change', renderMovies);
  document.getElementById('releasedTheatrically').addEventListener('change', renderMovies);
  document.getElementById('sortOrder').addEventListener('change', renderMovies);
  document.getElementById('closeDialog').addEventListener('click', () => {
    document.getElementById('movieDialog').close();
  });
  document.getElementById('movieDialog').addEventListener('click', (event) => {
    const dialog = event.currentTarget;
    const bounds = dialog.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    ) {
      dialog.close();
    }
  });

  renderRuntimeLabel();
  loadCountries();
  loadOriginCountryNames();
  loadLanguageNames();
  refreshSavedListsAfterCacheRevision();
});

function createEmptyState() {
  return {
    version: 4,
    watchlist: null,
    includeWatchlist: false,
    lists: [],
    selectedListSlugs: [],
    movies: [],
    movieCacheKey: ''
  };
}

function stateStorageKey(username) {
  return `letterboxd_state_v4_${encodeURIComponent(username)}`;
}

function oldStateStorageKey(username) {
  return `letterboxd_state_v3_${encodeURIComponent(username)}`;
}

function previousStateStorageKey(username) {
  return `letterboxd_state_v2_${encodeURIComponent(username)}`;
}

function cleanLegacyCaches(username) {
  const oldKeys = [
    `watchlist_data_${username}`,
    oldStateStorageKey(username),
    previousStateStorageKey(username)
  ];
  const oldPrefix = `letterboxd_data_${username}_`;

  for (let index = localStorage.length - 1; index >= 0; index--) {
    const key = localStorage.key(index);
    if (oldKeys.includes(key) || key.startsWith(oldPrefix)) {
      localStorage.removeItem(key);
    }
  }
}

function validCachedMovie(movie) {
  return movie &&
    typeof movie.title === 'string' &&
    Array.isArray(movie.genres) &&
    movie.theatricalDates &&
    movie.providersByCountry;
}

function listKey(list) {
  return `${list.owner}/${list.slug}`;
}

function sanitizeLists(parsedLists, selectedKeys) {
  const lists = (Array.isArray(parsedLists) ? parsedLists : [])
    .map((list) => {
      const parsedUrl = list && parseListUrl(list.url);
      if (!parsedUrl) return null;
      return {
        ...parsedUrl,
        title: typeof list.title === 'string' ? list.title : titleFromSlug(parsedUrl.slug),
        films: Array.isArray(list.films) ? list.films : null,
        updatedAt: Number(list.updatedAt) || 0
      };
    })
    .filter(Boolean)
    .slice(0, MAX_SAVED_LISTS);
  const selections = new Set(Array.isArray(selectedKeys) ? selectedKeys : []);

  return {
    lists,
    selectedListSlugs: lists
      .filter((list) => selections.has(listKey(list)) || selections.has(list.slug))
      .map(listKey)
  };
}

function sanitizeSavedState(parsed, allowMovieCache) {
  if (!parsed || !Array.isArray(parsed.lists)) return null;
  const sanitizedLists = sanitizeLists(parsed.lists, parsed.selectedListSlugs);

  const parsedMovies = Array.isArray(parsed.movies) ? parsed.movies : [];
  const cachedMovies = allowMovieCache
    ? parsedMovies.filter(validCachedMovie).slice(0, MAX_SAVED_MOVIES)
    : [];
  const movieCacheKey = allowMovieCache && cachedMovies.length === parsedMovies.length
    ? parsed.movieCacheKey || ''
    : '';

  return {
    version: 4,
    watchlist: parsed.watchlist && Array.isArray(parsed.watchlist.films)
      ? {
        films: parsed.watchlist.films,
        updatedAt: Number(parsed.watchlist.updatedAt) || 0
      }
      : null,
    includeWatchlist: parsed.includeWatchlist === true,
    lists: sanitizedLists.lists,
    selectedListSlugs: sanitizedLists.selectedListSlugs,
    movies: cachedMovies,
    movieCacheKey: typeof movieCacheKey === 'string' ? movieCacheKey : ''
  };
}

function loadSharedLists(fallbackState) {
  const saved = localStorage.getItem(SHARED_LISTS_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      const sanitized = sanitizeLists(parsed.lists, parsed.selectedListSlugs);
      const movies = Array.isArray(parsed.movies)
        ? parsed.movies.filter(validCachedMovie).slice(0, MAX_SAVED_MOVIES)
        : [];
      return {
        ...sanitized,
        movies,
        movieCacheKey: movies.length === (Array.isArray(parsed.movies) ? parsed.movies.length : 0)
          ? (typeof parsed.movieCacheKey === 'string' ? parsed.movieCacheKey : '')
          : ''
      };
    } catch (error) {
      localStorage.removeItem(SHARED_LISTS_KEY);
    }
  }

  const sanitized = sanitizeLists(
    fallbackState && fallbackState.lists,
    fallbackState && fallbackState.selectedListSlugs
  );
  return {
    ...sanitized,
    movies: fallbackState && Array.isArray(fallbackState.movies)
      ? fallbackState.movies.filter(validCachedMovie).slice(0, MAX_SAVED_MOVIES)
      : [],
    movieCacheKey: fallbackState && typeof fallbackState.movieCacheKey === 'string'
      ? fallbackState.movieCacheKey
      : ''
  };
}

function loadUserState(username) {
  const saved = localStorage.getItem(stateStorageKey(username));
  if (saved) {
    try {
      const state = sanitizeSavedState(JSON.parse(saved), true);
      if (state) return state;
    } catch (error) {
      localStorage.removeItem(stateStorageKey(username));
    }
  }

  const oldSaved = localStorage.getItem(oldStateStorageKey(username));
  if (oldSaved) {
    try {
      const state = sanitizeSavedState(JSON.parse(oldSaved), false);
      if (state) return state;
    } catch (error) {
      localStorage.removeItem(oldStateStorageKey(username));
    }
  }

  const previousSaved = localStorage.getItem(previousStateStorageKey(username));
  if (previousSaved) {
    try {
      const state = sanitizeSavedState(JSON.parse(previousSaved), false);
      if (state) return state;
    } catch (error) {
      localStorage.removeItem(previousStateStorageKey(username));
    }
  }

  const migratedState = createEmptyState();
  const legacyWatchlist = localStorage.getItem(`watchlist_data_${username}`);
  if (legacyWatchlist) {
    try {
      const legacyMovies = JSON.parse(legacyWatchlist);
      if (Array.isArray(legacyMovies)) {
        const filmSlugs = Array.from(new Set(
          legacyMovies.map((movie) => movie.slug).filter(Boolean)
        ));
        if (filmSlugs.length > 0) {
          migratedState.watchlist = { films: filmSlugs, updatedAt: 0 };
        }
      }
    } catch (error) {
      localStorage.removeItem(`watchlist_data_${username}`);
    }
  }
  return migratedState;
}

function activateUser(username) {
  if (activeUsername === username) return;

  const hasSavedState = localStorage.getItem(stateStorageKey(username)) !== null;
  activeUsername = username;
  userState = loadUserState(username);
  const sharedState = loadSharedLists(userState);
  userState.lists = sharedState.lists;
  userState.selectedListSlugs = sharedState.selectedListSlugs;
  if (!userState.includeWatchlist) {
    userState.movies = sharedState.movies;
    userState.movieCacheKey = sharedState.movieCacheKey;
  }
  saveSharedLists();
  localStorage.setItem('lboxd_username', username);
  cleanLegacyCaches(username);
  if (!hasSavedState) saveUserState();

  document.getElementById('includeWatchlist').checked = userState.includeWatchlist;
  genreStates = new Map();
  originStates = new Map();
  languageStates = new Map();
  selectedProviders = new Set();
  renderListSources();
  showCachedSelection();
}

function ensureActiveUser() {
  const username = document.getElementById('usernameInput').value.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(username)) {
    setStatus('Ingresa un usuario válido de Letterboxd.');
    return null;
  }

  activateUser(username);
  return username;
}

function parseListUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;

  let url;
  try {
    const normalized = /^https?:\/\//i.test(value.trim())
      ? value.trim()
      : `https://${value.trim()}`;
    url = new URL(normalized);
  } catch (error) {
    return null;
  }

  const match = url.pathname.match(/^\/([^/]+)\/list\/([A-Za-z0-9-]+)(?:\/page\/\d+)?\/?$/);
  if (
    (url.hostname !== 'letterboxd.com' && url.hostname !== 'www.letterboxd.com') ||
    url.protocol !== 'https:' ||
    !match
  ) {
    return null;
  }

  const owner = match[1];
  const slug = match[2];
  return {
    owner,
    slug,
    url: `https://letterboxd.com/${owner}/list/${slug}/`
  };
}

function isBoxdShortUrl(value) {
  try {
    const normalized = /^https?:\/\//i.test(value.trim())
      ? value.trim()
      : `https://${value.trim()}`;
    const url = new URL(normalized);
    return url.protocol === 'https:' &&
      (url.hostname === 'boxd.it' || url.hostname === 'www.boxd.it') &&
      /^\/[A-Za-z0-9]+\/?$/.test(url.pathname);
  } catch (error) {
    return false;
  }
}

async function resolveShortListUrl(value) {
  const params = new URLSearchParams({ action: 'resolve', url: value.trim() });
  const response = await fetch(`/api/lists?${params}`);
  if (!response.ok) throw await responseError(response, 'No se pudo resolver el enlace corto');

  const data = await response.json();
  const resolvedList = data && data.owner && data.slug
    ? parseListUrl(`https://letterboxd.com/${data.owner}/list/${data.slug}/`)
    : null;
  if (!resolvedList) {
    throw new Error('El enlace no corresponde a una lista pública de Letterboxd.');
  }
  return resolvedList;
}

function titleFromSlug(slug) {
  return slug.replace(/-/g, ' ');
}

async function addListUrl() {
  const input = document.getElementById('manualListUrl');
  let parsedUrl = parseListUrl(input.value);
  if (!parsedUrl && isBoxdShortUrl(input.value)) {
    try {
      setStatus('Resolviendo enlace corto de Letterboxd...');
      parsedUrl = await resolveShortListUrl(input.value);
    } catch (error) {
      setStatus(`Error: ${error.message}`);
      return;
    }
  }

  if (!parsedUrl) {
    setStatus('Ingresa una URL de lista pública de Letterboxd o un enlace corto de boxd.it.');
    return;
  }

  const parsedKey = listKey(parsedUrl);
  const existing = userState.lists.find((list) => listKey(list) === parsedKey);
  if (!existing && userState.lists.length >= MAX_SAVED_LISTS) {
    setStatus(`Puedes guardar hasta ${MAX_SAVED_LISTS} listas en este dispositivo.`);
    return;
  }

  if (!existing) {
    userState.lists.push({
      ...parsedUrl,
      title: titleFromSlug(parsedUrl.slug),
      films: null,
      updatedAt: 0
    });
  }
  if (!userState.selectedListSlugs.includes(parsedKey)) {
    userState.selectedListSlugs.push(parsedKey);
  }

  input.value = '';
  renderListSources();
  saveUserState();
  setStatus(`Agregando y cargando "${titleFromSlug(parsedUrl.slug)}"...`);
  await loadSelectedLists(false);
}

function renderListSources() {
  const container = document.getElementById('listChoices');
  container.innerHTML = '';

  if (userState.lists.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-lists';
    empty.textContent = 'Todavía no has añadido listas.';
    container.appendChild(empty);
  }

  userState.lists.forEach((list) => {
    const row = document.createElement('div');
    row.className = 'list-choice';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'listSource';
    checkbox.value = listKey(list);
    checkbox.checked = userState.selectedListSlugs.includes(listKey(list));
    checkbox.addEventListener('change', () => {
      userState.selectedListSlugs = Array.from(
        container.querySelectorAll('input[name="listSource"]:checked')
      ).map((input) => input.value);
      saveUserState();
      updateListButtons();
      showCachedSelection();
    });

    const link = document.createElement('a');
    link.href = list.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = list.title;
    link.title = list.url;

    const cacheStatus = document.createElement('span');
    cacheStatus.className = 'list-state';
    cacheStatus.textContent = Array.isArray(list.films)
      ? `${list.films.length} películas guardadas`
      : 'Sin cargar';

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'list-remove';
    removeButton.textContent = 'Quitar';
    removeButton.addEventListener('click', () => removeList(listKey(list)));

    row.append(checkbox, link, cacheStatus, removeButton);
    container.appendChild(row);
  });

  updateListButtons();
}

function updateListButtons() {
  const hasSelection = userState.selectedListSlugs.some(
    (key) => userState.lists.some((list) => listKey(list) === key)
  );
  document.getElementById('scrapeBtn').disabled = !hasSelection;
  document.getElementById('refreshListsBtn').disabled = !hasSelection;
}

function removeList(key) {
  userState.lists = userState.lists.filter((list) => listKey(list) !== key);
  userState.selectedListSlugs = userState.selectedListSlugs.filter((item) => item !== key);
  renderListSources();
  saveUserState();
  showCachedSelection();
  setStatus('Lista quitada de este dispositivo.');
}

function getLocalMappings() {
  const cached = localStorage.getItem('lboxd_tmdb_mappings');
  if (!cached) return {};
  try {
    const mappings = JSON.parse(cached);
    return mappings && typeof mappings === 'object' && !Array.isArray(mappings) ? mappings : {};
  } catch (error) {
    localStorage.removeItem('lboxd_tmdb_mappings');
    return {};
  }
}

function saveLocalMappings(newMappings) {
  const current = getLocalMappings();
  const updated = { ...current, ...newMappings };
  const entries = Object.entries(updated);
  const trimmed = entries.length > 5000
    ? Object.fromEntries(entries.slice(-5000))
    : updated;

  try {
    localStorage.setItem('lboxd_tmdb_mappings', JSON.stringify(trimmed));
  } catch (error) {
    setStatus('No se pudieron guardar algunos mapeos localmente; puedes continuar usando los datos de esta sesión.');
  }
}

function saveUserState() {
  saveSharedLists();
  if (!activeUsername) return;

  let remainingFilms = MAX_SAVED_FILMS;
  let skippedFilmCache = false;

  function copySource(source) {
    if (!source || !Array.isArray(source.films)) return source;
    if (source.films.length > remainingFilms) {
      skippedFilmCache = true;
      return { ...source, films: null };
    }
    remainingFilms -= source.films.length;
    return { ...source, films: source.films };
  }

  const snapshot = {
    version: 4,
    watchlist: copySource(userState.watchlist),
    includeWatchlist: userState.includeWatchlist,
    lists: userState.lists.slice(0, MAX_SAVED_LISTS).map(copySource),
    selectedListSlugs: userState.selectedListSlugs,
    movies: userState.movies.length <= MAX_SAVED_MOVIES ? userState.movies : [],
    movieCacheKey: userState.movieCacheKey
  };
  if (userState.movies.length > MAX_SAVED_MOVIES) skippedFilmCache = true;

  try {
    localStorage.setItem(stateStorageKey(activeUsername), JSON.stringify(snapshot));
    if (skippedFilmCache) {
      setStatus('Algunas películas no se guardaron en la caché para mantenerla liviana.');
    }
  } catch (error) {
    const lightSnapshot = {
      version: 4,
      watchlist: userState.watchlist ? { ...userState.watchlist, films: null } : null,
      includeWatchlist: userState.includeWatchlist,
      lists: userState.lists.map((list) => ({ ...list, films: null })),
      selectedListSlugs: userState.selectedListSlugs,
      movies: [],
      movieCacheKey: ''
    };
    try {
      localStorage.setItem(stateStorageKey(activeUsername), JSON.stringify(lightSnapshot));
      setStatus('El almacenamiento está lleno. Se guardaron las URL, pero no el contenido.');
    } catch (storageError) {
      setStatus('No se pudo guardar la información en este dispositivo.');
    }
  }
}

function saveSharedLists() {
  let remainingFilms = MAX_SAVED_FILMS;
  const lists = userState.lists.slice(0, MAX_SAVED_LISTS).map((list) => {
    if (!Array.isArray(list.films)) return { ...list, films: null };
    if (list.films.length > remainingFilms) {
      remainingFilms = 0;
      return { ...list, films: null };
    }
    remainingFilms -= list.films.length;
    return { ...list, films: list.films };
  });
  const listSources = userState.includeWatchlist ? [] : getSelectedSources();
  const selectedListSlugs = new Set(listSources.flatMap((source) => source.films));
  const expectedCacheKey = getMovieCacheKey(
    listSources.map((source) => source.id),
    Array.from(selectedListSlugs)
  );
  const canSaveMovieCache = !userState.includeWatchlist &&
    userState.movieCacheKey === expectedCacheKey &&
    userState.movies.length <= MAX_SAVED_MOVIES;
  const movies = canSaveMovieCache ? userState.movies : [];
  const snapshot = {
    version: 1,
    lists,
    selectedListSlugs: userState.selectedListSlugs,
    movies,
    movieCacheKey: canSaveMovieCache ? expectedCacheKey : ''
  };

  try {
    localStorage.setItem(SHARED_LISTS_KEY, JSON.stringify(snapshot));
  } catch (error) {
    setStatus('No se pudieron guardar las listas en este dispositivo.');
  }
}

async function loadCountries() {
  const savedCountry = localStorage.getItem('tmdb_release_country') || 'AR';
  try {
    const response = await fetch('/api/tmdb?endpoint=countries');
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `TMDB respondió ${response.status}`);
    }

    const data = await response.json();
    countries = Array.isArray(data) ? data : countries;
    if (!countries.some((country) => country.iso_3166_1 === 'AR')) {
      countries.push({ iso_3166_1: 'AR', name: 'Argentina' });
    }
    countries.sort((left, right) => left.name.localeCompare(right.name));
    countryNames = new Map(countries.map((country) => [country.iso_3166_1, country.name]));

    const countrySelect = document.getElementById('releaseCountry');
    countrySelect.replaceChildren();
    countries.forEach((country) => {
      const option = document.createElement('option');
      option.value = country.iso_3166_1;
      option.textContent = country.name;
      countrySelect.appendChild(option);
    });
    countrySelect.value = countryNames.has(savedCountry) ? savedCountry : 'AR';
    renderFilterOptions();
    renderMovies();
  } catch (error) {
    setStatus(`No se pudo cargar la lista de países de TMDB: ${error.message}`);
  }
}

async function loadOriginCountryNames() {
  try {
    const response = await fetch('/api/country-names');
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `El servidor respondió ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('La respuesta de países no tiene el formato esperado');
    originCountryNames = new Map(
      data
        .filter((country) => /^[A-Z]{2}$/.test(country.iso_3166_1) && country.name)
        .map((country) => [country.iso_3166_1, country.name])
    );
    if (originCountryNames.size === 0) throw new Error('No hay nombres de países válidos');
    renderFilterOptions();
    renderMovies();
  } catch (error) {
    setStatus(`No se pudieron cargar los nombres de países de origen: ${error.message}`);
  }
}

async function loadLanguageNames() {
  try {
    const response = await fetch('/api/language-names');
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `El servidor respondió ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('La respuesta de idiomas no tiene el formato esperado');
    languageNames = new Map(
      data
        .filter((language) => /^[a-z]{2}$/.test(language.two_letters) && language.spanish_name)
        .map((language) => [language.two_letters, language.spanish_name])
    );
    if (languageNames.size === 0) throw new Error('No hay nombres de idiomas válidos');
    renderFilterOptions();
    renderMovies();
  } catch (error) {
    setStatus(`No se pudieron cargar los nombres de idiomas: ${error.message}`);
  }
}

async function loadWatchlist(forceRefresh) {
  const username = ensureActiveUser();
  if (!username) return;

  userState.includeWatchlist = true;
  document.getElementById('includeWatchlist').checked = true;
  saveUserState();

  try {
    await fetchWatchlist(username, forceRefresh);
    await updateCombinedMovies();
  } catch (error) {
    setStatus(`Error: ${error.message}`);
  }
}

async function fetchWatchlist(username, forceRefresh) {
  if (!forceRefresh && userState.watchlist && Array.isArray(userState.watchlist.films)) {
    setStatus('Usando la Watchlist guardada en este dispositivo.');
    return;
  }

  setProgress(5, 'Obteniendo Watchlist de Letterboxd...');
  const response = await fetch(`/api/watchlist?username=${encodeURIComponent(username)}`);
  if (!response.ok) throw await responseError(response, 'Error al obtener la Watchlist');
  const data = await response.json();
  userState.watchlist = {
    films: Array.from(new Set(data.watchlist || [])),
    updatedAt: Date.now()
  };
  saveUserState();
}

async function refreshEverything() {
  let username = null;
  if (userState.includeWatchlist) {
    username = ensureActiveUser();
    if (!username) return;
  }

  const selectedLists = userState.lists.filter(
    (list) => userState.selectedListSlugs.includes(listKey(list))
  );
  if (!userState.includeWatchlist && selectedLists.length === 0) {
    setStatus('Activa la Watchlist o selecciona al menos una lista para actualizar.');
    return;
  }

  try {
    if (userState.includeWatchlist) {
      setProgress(5, 'Actualizando Watchlist de Letterboxd...');
      await fetchWatchlist(username, true);
    }

    for (let index = 0; index < selectedLists.length; index++) {
      setProgress(
        10 + Math.round((index / Math.max(selectedLists.length, 1)) * 20),
        `Actualizando lista ${index + 1} de ${selectedLists.length}...`
      );
      await scrapeList(selectedLists[index]);
    }

    saveUserState();
    renderListSources();
    await updateCombinedMovies();
  } catch (error) {
    setStatus(`Error: ${error.message}`);
  }
}

async function loadSelectedLists(forceRefresh) {
  let username = null;
  if (userState.includeWatchlist) {
    username = ensureActiveUser();
    if (!username) return;
  }

  const selectedLists = userState.lists.filter(
    (list) => userState.selectedListSlugs.includes(listKey(list))
  );
  if (selectedLists.length === 0) {
    setStatus('Añade y selecciona al menos una lista.');
    return;
  }

  try {
    if (
      userState.includeWatchlist &&
      (!userState.watchlist || !Array.isArray(userState.watchlist.films))
    ) {
      await fetchWatchlist(username, false);
    }

    for (let index = 0; index < selectedLists.length; index++) {
      const list = selectedLists[index];
      if (!forceRefresh && Array.isArray(list.films)) continue;
      setProgress(
        5 + Math.round((index / Math.max(selectedLists.length, 1)) * 25),
        `${forceRefresh ? 'Actualizando' : 'Cargando'} "${list.title}"...`
      );
      await scrapeList(list);
      saveUserState();
    }

    renderListSources();
    await updateCombinedMovies(forceRefresh);
  } catch (error) {
    setStatus(`Error: ${error.message}`);
  }
}

async function refreshSavedListsAfterCacheRevision() {
  if (localStorage.getItem(LIST_CACHE_REVISION_KEY) === LIST_CACHE_REVISION) return;

  const selectedLists = userState.lists.filter(
    (list) => userState.selectedListSlugs.includes(listKey(list))
  );
  if (selectedLists.length === 0) {
    localStorage.setItem(LIST_CACHE_REVISION_KEY, LIST_CACHE_REVISION);
    return;
  }

  selectedLists.forEach((list) => {
    list.films = null;
    list.updatedAt = 0;
  });

  const watchlistSlugs = new Set(
    userState.includeWatchlist && userState.watchlist && Array.isArray(userState.watchlist.films)
      ? userState.watchlist.films
      : []
  );
  userState.movies = watchlistSlugs.size > 0
    ? userState.movies.filter((movie) => watchlistSlugs.has(movie.slug))
    : [];
  userState.movieCacheKey = '';
  moviesData = userState.movies;
  localStorage.setItem(LIST_CACHE_REVISION_KEY, LIST_CACHE_REVISION);
  saveUserState();
  renderListSources();
  renderFilterOptions();
  renderMovies();

  await loadSelectedLists(true);
}

async function scrapeList(list) {
  const params = new URLSearchParams({
    action: 'films',
    url: list.url
  });
  const response = await fetch(`/api/lists?${params}`, { cache: 'no-store' });
  if (!response.ok) throw await responseError(response, `Error en "${list.title}"`);

  const data = await response.json();
  list.films = Array.from(new Set(data.films || []));
  list.updatedAt = Date.now();
}

function getSelectedSources() {
  const sources = [];
  if (
    userState.includeWatchlist &&
    userState.watchlist &&
    Array.isArray(userState.watchlist.films)
  ) {
    sources.push({ id: `watchlist:${activeUsername}`, films: userState.watchlist.films });
  }

  userState.lists.forEach((list) => {
    if (
      userState.selectedListSlugs.includes(listKey(list)) &&
      Array.isArray(list.films)
    ) {
      sources.push({ id: `list:${listKey(list)}`, films: list.films });
    }
  });
  return sources;
}

function getMovieCacheKey(sources, slugs) {
  const sourceKey = sources.slice().sort().join(',');
  let hash = 2166136261;
  slugs.slice().sort().forEach((slug) => {
    for (let index = 0; index < slug.length; index++) {
      hash ^= slug.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    hash ^= 0;
    hash = Math.imul(hash, 16777619);
  });
  return `tmdb-v3:${sourceKey}:${slugs.length}:${(hash >>> 0).toString(36)}`;
}

async function updateCombinedMovies(forceRefresh = false) {
  const sources = getSelectedSources();
  const sourceIds = sources.map((source) => source.id).sort();
  const slugs = Array.from(new Set(sources.flatMap((source) => source.films)));

  if (slugs.length === 0) {
    moviesData = [];
    userState.movies = [];
    userState.movieCacheKey = getMovieCacheKey(sourceIds, slugs);
    saveUserState();
    renderFilterOptions();
    renderMovies();
    setStatus('No hay películas en las fuentes cargadas.');
    return;
  }

  const cacheKey = getMovieCacheKey(sourceIds, slugs);
  if (forceRefresh) {
    const currentSlugs = new Set(slugs);
    moviesData = userState.movies.filter((movie) => currentSlugs.has(movie.slug));
    userState.movies = moviesData;
    userState.movieCacheKey = '';
    saveUserState();
    renderFilterOptions();
    renderMovies();
  }

  if (!forceRefresh && userState.movieCacheKey === cacheKey && userState.movies.length > 0) {
    moviesData = userState.movies;
    renderFilterOptions();
    renderMovies();
    setStatus(`Se cargaron ${moviesData.length} películas guardadas.`);
    return;
  }

  try {
    const result = await resolveMovies(slugs);
    moviesData = result.movies;
    userState.movies = moviesData;
    userState.movieCacheKey = cacheKey;
    saveUserState();
    renderFilterOptions();
    renderMovies();

    const statusParts = [];
    if (result.unresolved.length > 0) {
      statusParts.push(`${result.unresolved.length} películas no se pudieron vincular con TMDB`);
    }
    if (result.detailFailures.length > 0) {
      statusParts.push(`${result.detailFailures.length} películas no devolvieron detalles de TMDB`);
    }
    if (statusParts.length > 0) {
      setStatus(statusParts.join('; ') + '.');
    } else {
      setStatus(`Se cargaron ${moviesData.length} películas.`);
    }
  } catch (error) {
    setStatus(`Error: ${error.message}`);
  }
}

async function resolveMovies(slugs) {
  const unresolved = [];
  const mappings = {};
  const mappingBatchSize = 5;

  for (let start = 0; start < slugs.length; start += mappingBatchSize) {
    const batch = slugs.slice(start, start + mappingBatchSize);
    const progress = 30 + Math.round((start / slugs.length) * 25);
    setProgress(progress, `Buscando IDs en Supabase y Letterboxd (${start + 1} de ${slugs.length})...`);
    const response = await fetch('/api/tmdb-id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slugs: batch })
    });
    if (!response.ok) throw await responseError(response, 'Error al obtener los IDs de TMDB');

    const data = await response.json();
    (data.mapping || []).forEach((item) => {
      const slug = item.film_query || item.lboxd_query;
      if (slug && item.tmdb_id) mappings[slug] = item.tmdb_id;
    });
    (data.unresolved || []).forEach((item) => {
      if (item.film_query) unresolved.push(item.film_query);
    });
  }

  const mappedItems = slugs
    .filter((slug) => mappings[slug])
    .map((slug) => ({ slug, tmdb_id: mappings[slug] }));
  const movieMap = new Map();
  const detailFailures = [];
  const detailBatchSize = 5;

  for (let start = 0; start < mappedItems.length; start += detailBatchSize) {
    const batch = mappedItems.slice(start, start + detailBatchSize);
    const progress = 60 + Math.round((start / Math.max(mappedItems.length, 1)) * 35);
    setProgress(progress, `Cargando datos y fechas de estreno (${start + 1} de ${mappedItems.length})...`);
    const results = await Promise.all(batch.map(async (item) => {
      try {
        const response = await fetch(`/api/tmdb?endpoint=movie&tmdb_id=${item.tmdb_id}`);
        if (!response.ok) throw await responseError(response, 'Error en TMDB');
        const data = await response.json();
        if (!data.title) {
          return { slug: item.slug, error: 'TMDB no devolvió detalles para esta película' };
        }
        return { movie: window.MovieData.normalizeMovie(data, item.slug) };
      } catch (error) {
        return { slug: item.slug, error: error.message };
      }
    }));

    results.forEach((result) => {
      if (result && result.movie && !movieMap.has(result.movie.tmdb_id)) {
        movieMap.set(result.movie.tmdb_id, result.movie);
      } else if (result && result.error) {
        detailFailures.push(result);
      }
    });
  }

  return { movies: Array.from(movieMap.values()), unresolved, detailFailures };
}

async function responseError(response, fallback) {
  const data = await response.json().catch(() => ({}));
  return new Error(data.error || `${fallback} (${response.status})`);
}

function showCachedSelection() {
  const selectedSlugs = new Set(
    getSelectedSources().flatMap((source) => source.films)
  );
  moviesData = userState.movies.filter((movie) => selectedSlugs.has(movie.slug));
  renderFilterOptions();
  renderMovies();
}

function renderFilterOptions() {
  const genres = new Map();
  const origins = new Set();
  const languages = new Set();
  const providers = new Map();
  const country = document.getElementById('releaseCountry').value || 'AR';

  moviesData.forEach((movie) => {
    movie.genres.forEach((genre) => genres.set(genre.id, genre.name));
    movie.origin_country.forEach((code) => origins.add(code));
    if (movie.original_language) languages.add(movie.original_language.toLowerCase());
    (movie.providersByCountry[country] || []).forEach((provider) => {
      providers.set(provider.provider_id, provider);
    });
  });

  pruneMap(genreStates, new Set(Array.from(genres.keys(), String)));
  pruneMap(originStates, origins);
  pruneMap(languageStates, languages);
  selectedProviders = new Set(
    Array.from(selectedProviders).filter((id) => providers.has(Number(id)))
  );

  renderTriStateFilters(
    document.getElementById('genreFilters'),
    Array.from(genres, ([id, name]) => ({ id: String(id), name })),
    genreStates
  );
  renderTriStateDropdown(
    document.getElementById('originFilters'),
    document.getElementById('originCountryFilterCount'),
    Array.from(origins, (code) => ({ id: code, name: originCountryName(code) })),
    originStates
  );
  renderTriStateDropdown(
    document.getElementById('languageFilters'),
    document.getElementById('languageFilterCount'),
    Array.from(languages, (code) => ({ id: code, name: languageName(code) })),
    languageStates
  );
  renderProviderFilters(Array.from(providers.values()));
}

function renderTriStateDropdown(container, countElement, options, stateMap) {
  container.replaceChildren();
  const activeCount = Array.from(stateMap.values()).filter((state) => state !== 'neutral').length;
  countElement.textContent =
    activeCount === 0 ? '' : `${activeCount} activo${activeCount === 1 ? '' : 's'}`;

  if (options.length === 0) {
    container.appendChild(emptyFacet());
    return;
  }

  options.sort((left, right) => left.name.localeCompare(right.name, 'es'));
  options.forEach((option) => {
    const button = document.createElement('button');
    const state = stateMap.get(option.id) || 'neutral';
    button.type = 'button';
    button.className = `facet-dropdown-option state-${state}`;
    button.setAttribute('aria-pressed', String(state !== 'neutral'));
    button.setAttribute(
      'aria-label',
      `${option.name}: ${state === 'include' ? 'incluido' : state === 'exclude' ? 'excluido' : 'neutral'}. Pulsa para cambiar el estado.`
    );

    const name = document.createElement('span');
    name.textContent = option.name;
    const indicator = document.createElement('span');
    indicator.className = 'facet-dropdown-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    indicator.textContent = state === 'include' ? '✓' : state === 'exclude' ? '×' : '';
    button.append(name, indicator);

    button.addEventListener('click', () => {
      const current = stateMap.get(option.id);
      if (!current) stateMap.set(option.id, 'include');
      else if (current === 'include') stateMap.set(option.id, 'exclude');
      else stateMap.delete(option.id);
      renderFilterOptions();
      renderMovies();
    });
    container.appendChild(button);
  });
}

function pruneMap(map, validIds) {
  Array.from(map.keys()).forEach((id) => {
    if (!validIds.has(String(id))) map.delete(id);
  });
}

function renderTriStateFilters(container, options, stateMap) {
  container.replaceChildren();
  if (options.length === 0) {
    container.appendChild(emptyFacet());
    return;
  }

  options.sort((left, right) => left.name.localeCompare(right.name));
  options.forEach((option) => {
    const button = document.createElement('button');
    const state = stateMap.get(option.id) || 'neutral';
    button.type = 'button';
    button.className = `facet-chip state-${state}`;
    button.setAttribute('aria-pressed', String(state !== 'neutral'));
    button.textContent = option.name;
    if (state !== 'neutral') {
      const stateLabel = document.createElement('small');
      stateLabel.textContent = state === 'include' ? 'Incluir' : 'Excluir';
      button.appendChild(stateLabel);
    }
    button.addEventListener('click', () => {
      const current = stateMap.get(option.id);
      if (!current) stateMap.set(option.id, 'include');
      else if (current === 'include') stateMap.set(option.id, 'exclude');
      else stateMap.delete(option.id);
      renderFilterOptions();
      renderMovies();
    });
    container.appendChild(button);
  });
}

function renderProviderFilters(providers) {
  const container = document.getElementById('providerFilters');
  container.replaceChildren();
  const logoProviders = providers.filter((provider) => provider.logo_path);
  if (logoProviders.length === 0) {
    container.appendChild(emptyFacet());
    return;
  }

  logoProviders.sort((left, right) => left.display_priority - right.display_priority);
  logoProviders.forEach((provider) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `facet-chip provider-chip${selectedProviders.has(Number(provider.provider_id)) ? ' selected' : ''}`;
    button.setAttribute('aria-pressed', String(selectedProviders.has(Number(provider.provider_id))));
    button.setAttribute('aria-label', provider.provider_name);
    const logo = document.createElement('img');
    logo.src = `${TMDB_IMAGE_BASE}${provider.logo_path}`;
    logo.alt = '';
    logo.loading = 'lazy';
    logo.addEventListener('error', () => button.remove(), { once: true });
    button.appendChild(logo);
    button.addEventListener('click', () => {
      const id = Number(provider.provider_id);
      if (selectedProviders.has(id)) selectedProviders.delete(id);
      else selectedProviders.add(id);
      renderFilterOptions();
      renderMovies();
    });
    container.appendChild(button);
  });
}

function emptyFacet() {
  const empty = document.createElement('span');
  empty.className = 'facet-empty';
  empty.textContent = moviesData.length > 0 ? 'Sin opciones disponibles' : 'Carga películas para ver opciones';
  return empty;
}

function countryName(code) {
  return countryNames.get(code) || code;
}

function originCountryName(code) {
  return originCountryNames.get(code) || countryName(code);
}

function languageName(code) {
  const normalized = code.toLowerCase();
  const name = languageNames.get(normalized) || window.MovieData.languageName(normalized);
  return name.charAt(0).toLocaleUpperCase('es') + name.slice(1);
}

function renderRuntimeLabel() {
  const value = Number(document.getElementById('maxRuntime').value);
  document.getElementById('runtimeDisplay').textContent =
    value === 240 ? '240+ min' : `${value} min`;
}

function renderMovies() {
  const container = document.getElementById('movieGrid');
  container.replaceChildren();

  const currentCountry = document.getElementById('releaseCountry').value || 'AR';
  const filtered = window.MovieData.filterAndSort(moviesData, {
    country: currentCountry,
    genreStates,
    originStates,
    languageStates,
    providers: selectedProviders,
    maxRuntime: Number(document.getElementById('maxRuntime').value),
    releasedDigital: document.getElementById('releasedDigital').checked,
    releasedTheatrically: document.getElementById('releasedTheatrically').checked,
    sortOrder: document.getElementById('sortOrder').value
  });

  const resultCount = document.getElementById('resultCount');
  resultCount.textContent = moviesData.length === 0
    ? 'Aún no hay películas cargadas'
    : `${filtered.length} de ${moviesData.length} películas`;

  if (filtered.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-results';
    empty.textContent = moviesData.length > 0
      ? 'Ninguna película coincide con los filtros actuales.'
      : 'Carga la Watchlist o añade una lista para ver películas.';
    container.appendChild(empty);
    return;
  }

  filtered.forEach((movie) => {
    const theatricalDate = movie.theatricalDates[currentCountry] || '';
    const year = (movie.release_date || theatricalDate || '').slice(0, 4);
    const providers = movie.providersByCountry[currentCountry] || [];
    const row = document.createElement('article');
    row.className = 'movie-row';

    const poster = document.createElement(movie.poster_path ? 'img' : 'div');
    poster.className = 'movie-poster';
    if (movie.poster_path) {
      poster.src = `${TMDB_IMAGE_BASE}${movie.poster_path}`;
      poster.alt = movie.title ? `Póster de ${movie.title}` : 'Póster de película';
      poster.loading = 'lazy';
    } else {
      poster.classList.add('movie-poster-placeholder');
      poster.setAttribute('role', 'img');
      poster.setAttribute('aria-label', 'Sin póster');
      poster.textContent = 'Sin póster';
    }

    const main = document.createElement('div');
    main.className = 'movie-main';
    const heading = document.createElement('div');
    heading.className = 'movie-heading';
    const title = document.createElement('button');
    title.type = 'button';
    title.className = 'movie-title-button';
    title.textContent = movie.title || 'Sin título';
    title.addEventListener('click', () => openMovieDialog(movie));
    heading.appendChild(title);

    if (year) {
      const yearLabel = document.createElement('span');
      yearLabel.className = 'movie-year';
      yearLabel.textContent = movie.runtime ? `${year} (${movie.runtime} min)` : year;
      heading.appendChild(yearLabel);
    }

    if (movie.original_title && movie.original_title !== movie.title) {
      const originalTitle = document.createElement('p');
      originalTitle.className = 'original-title';
      originalTitle.textContent = movie.original_title;
      main.appendChild(heading);
      main.appendChild(originalTitle);
    } else {
      main.appendChild(heading);
    }

    const metadata = document.createElement('div');
    metadata.className = 'movie-metadata';
    appendMetadata(metadata, 'Digital', window.MovieData.formatDate(movie.digitalDate));
    appendMetadata(metadata, 'Cines', window.MovieData.formatDate(theatricalDate));
    main.appendChild(metadata);

    if (providers.length > 0) {
      const available = document.createElement('div');
      available.className = 'movie-providers';
      providers.forEach((provider) => {
        if (!provider.logo_path) return;
        const logo = document.createElement('img');
        logo.src = `${TMDB_IMAGE_BASE}${provider.logo_path}`;
        logo.alt = '';
        logo.setAttribute('aria-label', provider.provider_name);
        logo.loading = 'lazy';
        logo.addEventListener('error', () => logo.remove(), { once: true });
        available.appendChild(logo);
      });
      main.appendChild(available);
    }

    const link = document.createElement('a');
    link.className = 'letterboxd-link';
    link.href = `https://letterboxd.com/film/${encodeURIComponent(movie.slug)}/`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', `Abrir ${movie.title} en Letterboxd`);
    const logo = document.createElement('img');
    logo.src = '/images/lboxd-logo.jpeg';
    logo.alt = '';
    logo.addEventListener('error', () => logo.remove(), { once: true });
    const linkText = document.createElement('span');
    linkText.textContent = 'Letterboxd';
    link.append(logo, linkText);

    row.append(poster, main, link);
    container.appendChild(row);
  });
}

function appendMetadata(container, label, value) {
  const item = document.createElement('span');
  item.className = 'metadata-item';
  const name = document.createElement('strong');
  name.textContent = `${label}: `;
  const content = document.createElement('span');
  content.textContent = value;
  item.append(name, content);
  container.appendChild(item);
}

function openMovieDialog(movie) {
  const dialog = document.getElementById('movieDialog');
  const content = document.getElementById('movieDialogContent');
  const currentCountry = document.getElementById('releaseCountry').value || 'AR';
  const theatricalDate = movie.theatricalDates[currentCountry] || '';
  const providers = movie.providersByCountry[currentCountry] || [];
  content.replaceChildren();

  const header = document.createElement('header');
  header.className = 'dialog-header';
  if (movie.poster_path) {
    const poster = document.createElement('img');
    poster.src = `https://image.tmdb.org/t/p/w500${movie.poster_path}`;
    poster.alt = '';
    header.appendChild(poster);
  }

  const heading = document.createElement('div');
  const title = document.createElement('h2');
  title.id = 'dialogTitle';
  title.textContent = movie.title || 'Sin título';
  heading.appendChild(title);
  const year = (movie.release_date || theatricalDate || '').slice(0, 4);
  if (year || movie.runtime) {
    const yearRuntime = document.createElement('p');
    yearRuntime.className = 'movie-year';
    yearRuntime.textContent = year
      ? (movie.runtime ? `${year} (${movie.runtime} min)` : year)
      : `(${movie.runtime} min)`;
    heading.appendChild(yearRuntime);
  }
  if (movie.original_title) {
    const original = document.createElement('p');
    original.className = 'original-title';
    original.textContent = movie.original_title;
    heading.appendChild(original);
  }
  if (movie.tagline) {
    const tagline = document.createElement('p');
    tagline.className = 'dialog-tagline';
    tagline.textContent = movie.tagline;
    heading.appendChild(tagline);
  }
  header.appendChild(heading);
  content.appendChild(header);

  const dates = document.createElement('div');
  dates.className = 'dialog-facts';
  appendMetadata(dates, 'Estreno digital', window.MovieData.formatDate(movie.digitalDate));
  appendMetadata(dates, `Estreno en ${countryName(currentCountry)}`, window.MovieData.formatDate(theatricalDate));
  appendMetadata(dates, 'Idioma original', window.MovieData.languageName(movie.original_language));
  appendMetadata(
    dates,
    'Países de origen',
    movie.origin_country.map(countryName).join(', ') || 'Sin dato'
  );
  if (movie.status) appendMetadata(dates, 'Estado', movie.status);
  if (movie.vote_average) appendMetadata(dates, 'Puntuación TMDB', movie.vote_average.toFixed(1));
  content.appendChild(dates);

  appendDialogTags(content, 'Géneros', movie.genres.map((genre) => genre.name));
  appendProviderDetails(content, providers);
  if (movie.overview) {
    const overviewHeading = document.createElement('h3');
    overviewHeading.textContent = 'Sinopsis';
    const overview = document.createElement('p');
    overview.className = 'dialog-overview';
    overview.textContent = movie.overview;
    content.append(overviewHeading, overview);
  }

  dialog.showModal();
}

function appendDialogTags(container, headingText, values) {
  const section = document.createElement('section');
  section.className = 'dialog-section';
  const heading = document.createElement('h3');
  heading.textContent = headingText;
  section.appendChild(heading);
  const list = document.createElement('div');
  list.className = 'dialog-tags';
  if (values.length === 0) {
    const empty = document.createElement('span');
    empty.textContent = 'Sin datos';
    list.appendChild(empty);
  } else {
    values.forEach((value) => {
      const tag = document.createElement('span');
      tag.className = 'dialog-tag';
      tag.textContent = value;
      list.appendChild(tag);
    });
  }
  section.appendChild(list);
  container.appendChild(section);
}

function appendProviderDetails(container, providers) {
  const section = document.createElement('section');
  section.className = 'dialog-section';
  const heading = document.createElement('h3');
  heading.textContent = `Streaming en ${countryName(document.getElementById('releaseCountry').value || 'AR')}`;
  section.appendChild(heading);

  const logoProviders = providers.filter((provider) => provider.logo_path);
  if (logoProviders.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = 'Sin logos de servicios disponibles.';
    section.appendChild(empty);
  } else {
    const list = document.createElement('div');
    list.className = 'dialog-provider-list';
    logoProviders.forEach((provider) => {
      const item = document.createElement('div');
      item.className = 'dialog-provider';
      item.setAttribute('role', 'img');
      item.setAttribute('aria-label', provider.provider_name);
      const logo = document.createElement('img');
      logo.src = `${TMDB_IMAGE_BASE}${provider.logo_path}`;
      logo.alt = '';
      logo.addEventListener('error', () => item.remove(), { once: true });
      item.appendChild(logo);
      list.appendChild(item);
    });
    section.appendChild(list);
  }
  container.appendChild(section);
}

function setStatus(message) {
  document.getElementById('statusMessage').textContent = message;
  const progress = document.getElementById('loadProgress');
  progress.hidden = true;
  progress.value = 0;
}

function setProgress(value, message) {
  document.getElementById('statusMessage').textContent = message;
  const progress = document.getElementById('loadProgress');
  progress.hidden = false;
  progress.value = Math.max(0, Math.min(100, value));
}
