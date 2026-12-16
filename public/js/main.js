const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p/w500';
const MAX_SAVED_LISTS = 20;
const MAX_SAVED_FILMS = 10000;
const MAX_SAVED_MOVIES = 1000;

let moviesData = [];
let selectedProviders = [];
let activeUsername = '';
let userState = createEmptyState();

document.addEventListener('DOMContentLoaded', () => {
  const savedUsername = localStorage.getItem('lboxd_username');
  if (savedUsername) {
    document.getElementById('usernameInput').value = savedUsername;
    activateUser(savedUsername);
  } else {
    renderListSources();
  }

  document.getElementById('loadBtn').addEventListener('click', () => loadWatchlist(false));
  document.getElementById('refreshBtn').addEventListener('click', () => loadWatchlist(true));
  document.getElementById('addListBtn').addEventListener('click', addListUrl);
  document.getElementById('scrapeBtn').addEventListener('click', () => loadSelectedLists(false));
  document.getElementById('refreshListsBtn').addEventListener('click', () => loadSelectedLists(true));
  document.getElementById('usernameInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') loadWatchlist(false);
  });

  document.getElementById('minRuntime').addEventListener('input', handleRuntimeChange);
  document.getElementById('maxRuntime').addEventListener('input', handleRuntimeChange);
});

function createEmptyState() {
  return {
    version: 2,
    watchlist: null,
    lists: [],
    selectedListSlugs: [],
    movies: [],
    movieCacheKey: ''
  };
}

function stateStorageKey(username) {
  return `letterboxd_state_v2_${encodeURIComponent(username)}`;
}

function cleanLegacyCaches(username) {
  const oldKeys = [`watchlist_data_${username}`];
  const oldPrefix = `letterboxd_data_${username}_`;

  for (let index = localStorage.length - 1; index >= 0; index--) {
    const key = localStorage.key(index);
    if (oldKeys.includes(key) || key.startsWith(oldPrefix)) {
      localStorage.removeItem(key);
    }
  }
}

function loadUserState(username) {
  const saved = localStorage.getItem(stateStorageKey(username));
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (parsed.version === 2 && Array.isArray(parsed.lists)) {
        const lists = parsed.lists
          .map((list) => {
            const parsedUrl = list && parseListUrl(list.url, username);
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

        return {
          version: 2,
          watchlist: parsed.watchlist && Array.isArray(parsed.watchlist.films)
            ? {
              films: parsed.watchlist.films,
              updatedAt: Number(parsed.watchlist.updatedAt) || 0
            }
            : null,
          lists,
          selectedListSlugs: Array.isArray(parsed.selectedListSlugs)
            ? parsed.selectedListSlugs.filter((slug) => lists.some((list) => list.slug === slug))
            : [],
          movies: Array.isArray(parsed.movies) ? parsed.movies : [],
          movieCacheKey: typeof parsed.movieCacheKey === 'string' ? parsed.movieCacheKey : ''
        };
      }
    } catch (error) {
      localStorage.removeItem(stateStorageKey(username));
    }
  }

  const migratedState = createEmptyState();
  const legacyWatchlist = localStorage.getItem(`watchlist_data_${username}`);
  if (legacyWatchlist) {
    try {
      const legacyMovies = JSON.parse(legacyWatchlist);
      if (Array.isArray(legacyMovies)) {
        migratedState.movies = legacyMovies;
        const filmSlugs = Array.from(new Set(
          legacyMovies.map((movie) => movie.slug).filter(Boolean)
        ));
        if (filmSlugs.length > 0) {
          migratedState.watchlist = { films: filmSlugs, updatedAt: 0 };
          migratedState.movieCacheKey = getMovieCacheKey(['watchlist'], filmSlugs);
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
  localStorage.setItem('lboxd_username', username);
  cleanLegacyCaches(username);
  if (!hasSavedState) saveUserState();
  moviesData = userState.movies;
  selectedProviders = [];
  renderListSources();
  renderProvidersFilter();
  renderMovies();
}

function ensureActiveUser() {
  const username = document.getElementById('usernameInput').value.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(username)) {
    updateStatus('Ingresa un usuario válido de Letterboxd.');
    return null;
  }

  activateUser(username);
  return username;
}

function parseListUrl(value, username) {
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
    !match ||
    match[1].toLowerCase() !== username.toLowerCase()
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

function titleFromSlug(slug) {
  return slug.replace(/-/g, ' ');
}

async function addListUrl() {
  const username = ensureActiveUser();
  if (!username) return;

  const input = document.getElementById('manualListUrl');
  const parsedUrl = parseListUrl(input.value, username);
  if (!parsedUrl) {
    updateStatus('Ingresa una URL pública de lista de este usuario, como letterboxd.com/usuario/list/nombre/.');
    return;
  }

  const existing = userState.lists.find((list) => list.slug === parsedUrl.slug);
  if (!existing && userState.lists.length >= MAX_SAVED_LISTS) {
    updateStatus(`Puedes guardar hasta ${MAX_SAVED_LISTS} listas en este dispositivo.`);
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
  if (!userState.selectedListSlugs.includes(parsedUrl.slug)) {
    userState.selectedListSlugs.push(parsedUrl.slug);
  }

  input.value = '';
  renderListSources();
  saveUserState();
  updateStatus(`Agregando y cargando "${titleFromSlug(parsedUrl.slug)}"...`);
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
    checkbox.value = list.slug;
    checkbox.checked = userState.selectedListSlugs.includes(list.slug);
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
    removeButton.addEventListener('click', () => removeList(list.slug));

    row.append(checkbox, link, cacheStatus, removeButton);
    container.appendChild(row);
  });

  updateListButtons();
}

function updateListButtons() {
  const hasSelection = userState.selectedListSlugs.some(
    (slug) => userState.lists.some((list) => list.slug === slug)
  );
  document.getElementById('scrapeBtn').disabled = !hasSelection;
  document.getElementById('refreshListsBtn').disabled = !hasSelection;
}

function removeList(slug) {
  userState.lists = userState.lists.filter((list) => list.slug !== slug);
  userState.selectedListSlugs = userState.selectedListSlugs.filter((item) => item !== slug);
  renderListSources();
  saveUserState();
  showCachedSelection();
  updateStatus('Lista quitada de este dispositivo.');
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
    updateStatus('No se pudieron guardar algunos mapeos localmente; puedes continuar usando los datos de esta sesión.');
  }
}

function saveUserState() {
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
    version: 2,
    watchlist: copySource(userState.watchlist),
    lists: userState.lists.slice(0, MAX_SAVED_LISTS).map(copySource),
    selectedListSlugs: userState.selectedListSlugs,
    movies: userState.movies.length <= MAX_SAVED_MOVIES ? userState.movies : [],
    movieCacheKey: userState.movieCacheKey
  };

  if (userState.movies.length > MAX_SAVED_MOVIES) skippedFilmCache = true;

  try {
    localStorage.setItem(stateStorageKey(activeUsername), JSON.stringify(snapshot));
    if (skippedFilmCache) {
      updateStatus('Contenido actualizado. Algunas listas son demasiado grandes para guardarse completas en este dispositivo.');
    }
  } catch (error) {
    const lightSnapshot = {
      version: 2,
      watchlist: userState.watchlist ? { ...userState.watchlist, films: null } : null,
      lists: userState.lists.map((list) => ({ ...list, films: null })),
      selectedListSlugs: userState.selectedListSlugs,
      movies: [],
      movieCacheKey: ''
    };
    try {
      localStorage.setItem(stateStorageKey(activeUsername), JSON.stringify(lightSnapshot));
      updateStatus('El almacenamiento del dispositivo está lleno. Se guardaron las URL, pero no el contenido.');
    } catch (storageError) {
      updateStatus('No se pudo guardar la información en este dispositivo.');
    }
  }
}

async function loadWatchlist(forceRefresh) {
  const username = ensureActiveUser();
  if (!username) return;

  try {
    if (!forceRefresh && userState.watchlist && Array.isArray(userState.watchlist.films)) {
      updateStatus('Usando la Watchlist guardada en este dispositivo...');
    } else {
      updateStatus('Obteniendo Watchlist de Letterboxd...');
      const response = await fetch(`/api/watchlist?username=${encodeURIComponent(username)}`);
      if (!response.ok) throw new Error(`Error en Watchlist (${response.status})`);
      const data = await response.json();
      userState.watchlist = {
        films: Array.from(new Set(data.watchlist || [])),
        updatedAt: Date.now()
      };
      saveUserState();
    }

    await updateCombinedMovies();
  } catch (error) {
    updateStatus(`Error: ${error.message}`);
  }
}

async function loadSelectedLists(forceRefresh) {
  const username = ensureActiveUser();
  if (!username) return;

  const selectedLists = userState.lists.filter(
    (list) => userState.selectedListSlugs.includes(list.slug)
  );
  if (selectedLists.length === 0) {
    updateStatus('Añade y selecciona al menos una lista.');
    return;
  }

  try {
    for (const list of selectedLists) {
      if (!forceRefresh && Array.isArray(list.films)) continue;

      updateStatus(`${forceRefresh ? 'Actualizando' : 'Cargando'} "${list.title}"...`);
      const params = new URLSearchParams({
        action: 'films',
        username: list.owner,
        list: list.slug
      });
      const response = await fetch(`/api/lists?${params}`);
      if (!response.ok) throw new Error(`Error en "${list.title}" (${response.status})`);

      const data = await response.json();
      list.films = Array.from(new Set(data.films || []));
      list.updatedAt = Date.now();
      saveUserState();
    }

    renderListSources();
    await updateCombinedMovies();
  } catch (error) {
    updateStatus(`Error: ${error.message}`);
  }
}

function getSelectedSources() {
  const sources = [];
  if (userState.watchlist && Array.isArray(userState.watchlist.films)) {
    sources.push({ id: 'watchlist', films: userState.watchlist.films });
  }

  userState.lists.forEach((list) => {
    if (
      userState.selectedListSlugs.includes(list.slug) &&
      Array.isArray(list.films)
    ) {
      sources.push({ id: `list:${list.slug}`, films: list.films });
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
  return `${sourceKey}:${slugs.length}:${(hash >>> 0).toString(36)}`;
}

async function updateCombinedMovies() {
  const sources = getSelectedSources();
  const sourceIds = sources.map((source) => source.id).sort();
  const slugs = Array.from(new Set(sources.flatMap((source) => source.films)));

  if (slugs.length === 0) {
    moviesData = [];
    userState.movies = [];
    userState.movieCacheKey = getMovieCacheKey(sourceIds, slugs);
    saveUserState();
    renderProvidersFilter();
    renderMovies();
    updateStatus('No hay películas en las fuentes cargadas.');
    return;
  }

  const cacheKey = getMovieCacheKey(sourceIds, slugs);
  if (userState.movieCacheKey === cacheKey && userState.movies.length > 0) {
    moviesData = userState.movies;
    renderProvidersFilter();
    renderMovies();
    updateStatus('');
    return;
  }

  try {
    const result = await resolveMovies(slugs);
    moviesData = result.movies;
    userState.movies = moviesData;
    userState.movieCacheKey = cacheKey;
    saveUserState();
    renderProvidersFilter();
    renderMovies();
    const statusParts = [];
    if (result.unresolved.length > 0) {
      statusParts.push(`${result.unresolved.length} películas no se pudieron vincular con TMDB`);
    }
    if (result.detailFailures.length > 0) {
      statusParts.push(`${result.detailFailures.length} películas no devolvieron detalles de TMDB`);
    }
    if (statusParts.length > 0) {
      updateStatus(statusParts.join('; ') + '.');
    } else {
      updateStatus(`Se cargaron ${moviesData.length} películas.`);
    }
  } catch (error) {
    updateStatus(`Error: ${error.message}`);
  }
}

async function resolveMovies(slugs) {
  const unresolved = [];
  const mappings = {};
  const batchSize = 5;

  for (let start = 0; start < slugs.length; start += batchSize) {
    const batch = slugs.slice(start, start + batchSize);
    updateStatus(`Buscando IDs en Supabase y Letterboxd (${start + 1} de ${slugs.length})...`);
    const response = await fetch('/api/tmdb-id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slugs: batch })
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `Error al obtener los IDs de TMDB (${response.status})`);
    }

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
  const tmdbBatchSize = 5;

  for (let start = 0; start < mappedItems.length; start += tmdbBatchSize) {
    const batch = mappedItems.slice(start, start + tmdbBatchSize);
    updateStatus(`Cargando detalles de películas (${start + 1} de ${mappedItems.length})...`);
    const results = await Promise.all(batch.map(async (item) => {
      try {
        const [detailsResponse, providersResponse] = await Promise.all([
          fetch(`/api/tmdb?endpoint=details&tmdb_id=${item.tmdb_id}`),
          fetch(`/api/tmdb?endpoint=providers&tmdb_id=${item.tmdb_id}`)
        ]);
        if (!detailsResponse.ok || !providersResponse.ok) {
          return { slug: item.slug, error: `TMDB respondió ${detailsResponse.status}/${providersResponse.status}` };
        }

        const details = await detailsResponse.json();
        const providersData = await providersResponse.json();
        if (!details.title) {
          return { slug: item.slug, error: 'TMDB no devolvió detalles para esta película' };
        }

        const providers = providersData.results && providersData.results.AR
          ? providersData.results.AR.flatrate || []
          : [];
        providers.sort((a, b) => a.display_priority - b.display_priority);

        return {
          movie: {
            slug: item.slug,
            tmdb_id: item.tmdb_id,
            title: details.title,
            poster_path: details.poster_path,
            runtime: typeof details.runtime === 'number' ? details.runtime : 0,
            genres: details.genres || [],
            providers
          }
        };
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

function showCachedSelection() {
  const selectedSlugs = new Set(
    getSelectedSources().flatMap((source) => source.films)
  );
  moviesData = userState.movies.filter((movie) => selectedSlugs.has(movie.slug));
  renderProvidersFilter();
  renderMovies();
}

function handleRuntimeChange() {
  const minSlider = document.getElementById('minRuntime');
  const maxSlider = document.getElementById('maxRuntime');
  let minValue = parseInt(minSlider.value, 10);
  let maxValue = parseInt(maxSlider.value, 10);

  if (minValue > maxValue) {
    minValue = maxValue;
    minSlider.value = minValue;
  }

  const maxLabel = maxValue === 240 ? '240+ min' : `${maxValue} min`;
  document.getElementById('runtimeDisplay').textContent = `${minValue} min — ${maxLabel}`;
  renderMovies();
}

function updateStatus(message) {
  document.getElementById('statusMessage').textContent = message;
}

function renderProvidersFilter() {
  const container = document.getElementById('streamingFilters');
  container.innerHTML = '';
  const providersMap = new Map();

  moviesData.forEach((movie) => {
    (movie.providers || []).forEach((provider) => {
      if (!providersMap.has(provider.provider_id)) {
        providersMap.set(provider.provider_id, provider);
      }
    });
  });

  const availableProviderIds = new Set(providersMap.keys());
  selectedProviders = selectedProviders.filter((id) => availableProviderIds.has(id));

  providersMap.forEach((provider) => {
    const button = document.createElement('button');
    button.className = 'provider-btn';
    button.type = 'button';
    button.classList.toggle('active', selectedProviders.includes(provider.provider_id));
    button.title = provider.provider_name;
    button.setAttribute('aria-label', provider.provider_name);
    button.innerHTML = `<img src="${TMDB_IMAGE_BASE}${provider.logo_path}" alt="${provider.provider_name}">`;
    button.addEventListener('click', () => {
      selectedProviders = selectedProviders.includes(provider.provider_id)
        ? selectedProviders.filter((id) => id !== provider.provider_id)
        : [...selectedProviders, provider.provider_id];
      button.classList.toggle('active', selectedProviders.includes(provider.provider_id));
      renderMovies();
    });
    container.appendChild(button);
  });
}

function renderMovies() {
  const grid = document.getElementById('movieGrid');
  grid.innerHTML = '';
  let visibleCount = 0;
  const minRuntime = parseInt(document.getElementById('minRuntime').value, 10);
  const maxRuntime = parseInt(document.getElementById('maxRuntime').value, 10);

  moviesData.forEach((movie) => {
    const providers = movie.providers || [];
    const hasProvider = selectedProviders.length === 0 ||
      providers.some((provider) => selectedProviders.includes(provider.provider_id));
    const runtime = typeof movie.runtime === 'number' ? movie.runtime : 0;
    const matchesRuntime = runtime >= minRuntime && (maxRuntime === 240 || runtime <= maxRuntime);

    if (!hasProvider || !matchesRuntime) return;

    const card = document.createElement('article');
    card.className = 'movie-card';
    const poster = document.createElement('img');
    poster.className = 'poster';
    poster.src = movie.poster_path ? `${TMDB_IMAGE_BASE}${movie.poster_path}` : '';
    poster.alt = movie.title || 'Póster de película';

    const info = document.createElement('div');
    info.className = 'movie-info';
    const title = document.createElement('h4');
    title.textContent = movie.title || 'Sin título';
    const runtimeText = document.createElement('p');
    runtimeText.textContent = runtime ? `${runtime} min` : 'Duración no disponible';
    const providerList = document.createElement('div');
    providerList.className = 'providers-list';

    providers.forEach((provider) => {
      const logo = document.createElement('img');
      logo.src = `${TMDB_IMAGE_BASE}${provider.logo_path}`;
      logo.title = provider.provider_name;
      logo.alt = provider.provider_name;
      providerList.appendChild(logo);
    });

    info.append(title, runtimeText, providerList);
    card.append(poster, info);
    grid.appendChild(card);
    visibleCount++;
  });

  if (visibleCount === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-results';
    empty.textContent = moviesData.length > 0
      ? 'Ninguna película coincide con los filtros actuales.'
      : 'Carga la Watchlist o añade una lista para ver películas.';
    grid.appendChild(empty);
  }
}
