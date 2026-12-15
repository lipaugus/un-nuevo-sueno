const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p/w500';
let moviesData = [];
let selectedProviders = [];
let listsUsername = '';

document.addEventListener('DOMContentLoaded', () => {
  const savedUsername = localStorage.getItem('lboxd_username');
  if (savedUsername) {
    document.getElementById('usernameInput').value = savedUsername;
    const cacheKey = `watchlist_data_${savedUsername}`;
    const savedData = localStorage.getItem(cacheKey);
    
    if (savedData) {
      try {
        const parsed = JSON.parse(savedData);
        // Si los datos guardados son de la version anterior (sin runtime), limpiamos cache
        if (parsed.length > 0 && parsed[0].runtime === undefined) {
          localStorage.removeItem(cacheKey);
        } else {
          moviesData = parsed;
          renderProvidersFilter();
          renderMovies();
        }
      } catch (e) {
        localStorage.removeItem(cacheKey);
      }
    }
  }

  document.getElementById('loadBtn').addEventListener('click', discoverLists);
  document.getElementById('addListBtn').addEventListener('click', addManualList);
  document.getElementById('scrapeBtn').addEventListener('click', () => processSelection(false));
  document.getElementById('refreshBtn').addEventListener('click', () => processSelection(true));

  const minSlider = document.getElementById('minRuntime');
  const maxSlider = document.getElementById('maxRuntime');
  minSlider.addEventListener('input', handleRuntimeChange);
  maxSlider.addEventListener('input', handleRuntimeChange);
});

function handleRuntimeChange() {
  const minSlider = document.getElementById('minRuntime');
  const maxSlider = document.getElementById('maxRuntime');
  
  let minVal = parseInt(minSlider.value, 10);
  let maxVal = parseInt(maxSlider.value, 10);

  if (minVal > maxVal) {
    minVal = maxVal;
    minSlider.value = minVal;
  }

  const maxLabel = maxVal === 240 ? '240+ min' : `${maxVal} min`;
  document.getElementById('runtimeDisplay').innerText = `${minVal} min - ${maxLabel}`;
  renderMovies();
}

function getLocalMappings() {
  const cached = localStorage.getItem('lboxd_tmdb_mappings');
  return cached ? JSON.parse(cached) : {};
}

function saveLocalMappings(newMappings) {
  const current = getLocalMappings();
  const updated = { ...current, ...newMappings };
  localStorage.setItem('lboxd_tmdb_mappings', JSON.stringify(updated));
}

async function discoverLists() {
  const username = document.getElementById('usernameInput').value.trim();
  if (!username) return alert('Ingresa un usuario');

  localStorage.setItem('lboxd_username', username);
  listsUsername = '';
  document.getElementById('sourceSelection').hidden = true;
  try {
    updateStatus('Buscando listas públicas de Letterboxd...');
    const response = await fetch(`/api/lists?action=discover&username=${encodeURIComponent(username)}`);
    if (!response.ok) {
      const error = new Error(`Error al buscar listas (${response.status})`);
      error.status = response.status;
      throw error;
    }

    const data = await response.json();
    renderListChoices(data.lists || []);
    listsUsername = username;
    document.getElementById('sourceSelection').hidden = false;
    updateStatus(`Se encontraron ${(data.lists || []).length} listas públicas.`);
  } catch (err) {
    if (err.status === 403) {
      renderListChoices([]);
      listsUsername = username;
      document.getElementById('sourceSelection').hidden = false;
      updateStatus('Letterboxd bloqueó la búsqueda automática de listas (403). Puedes cargar la Watchlist o agregar una lista pública por URL.');
    } else {
      updateStatus(`Error: ${err.message}`);
    }
  }
}

function renderListChoices(lists) {
  const container = document.getElementById('listChoices');
  container.innerHTML = '';
  const sources = [{ id: 'watchlist', title: 'Watchlist' }, ...lists];

  sources.forEach((source, index) => {
    const label = document.createElement('label');
    label.className = 'list-choice';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'letterboxdSource';
    checkbox.value = source.id === 'watchlist' ? source.id : `list:${source.id}`;
    checkbox.checked = index === 0;

    const title = document.createElement('span');
    title.textContent = source.title;

    label.append(checkbox, title);
    container.appendChild(label);
  });
}

function addManualList() {
  const username = document.getElementById('usernameInput').value.trim();
  const listUrl = document.getElementById('manualListUrl').value.trim();
  if (!username || listsUsername !== username) {
    updateStatus('Primero busca las listas de este usuario.');
    return;
  }

  let url;
  try {
    url = new URL(listUrl);
  } catch (error) {
    updateStatus('Ingresa una URL válida de una lista de Letterboxd.');
    return;
  }

  const match = url.pathname.match(/^\/([^/]+)\/list\/([A-Za-z0-9-]+)(?:\/page\/\d+)?\/?$/);
  if (
    (url.hostname !== 'letterboxd.com' && url.hostname !== 'www.letterboxd.com') ||
    url.protocol !== 'https:' ||
    !match ||
    match[1].toLowerCase() !== username.toLowerCase()
  ) {
    updateStatus('La URL debe ser una lista pública de Letterboxd perteneciente a este usuario.');
    return;
  }

  const slug = match[2];
  const container = document.getElementById('listChoices');
  const value = `list:${slug}`;
  let checkbox = Array.from(container.querySelectorAll('input[name="letterboxdSource"]'))
    .find((item) => item.value === value);

  if (!checkbox) {
    const label = document.createElement('label');
    label.className = 'list-choice';
    checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'letterboxdSource';
    checkbox.value = value;

    const title = document.createElement('span');
    title.textContent = slug;
    label.append(checkbox, title);
    container.appendChild(label);
  }

  checkbox.checked = true;
  document.getElementById('manualListUrl').value = '';
  updateStatus(`Lista "${slug}" agregada a la selección.`);
}

async function processSelection(forceRefresh) {
  const username = document.getElementById('usernameInput').value.trim();
  if (!username) return alert('Ingresa un usuario');
  if (listsUsername !== username) {
    updateStatus('Primero busca las listas públicas de este usuario.');
    return;
  }

  const sourceIds = Array.from(
    document.querySelectorAll('input[name="letterboxdSource"]:checked')
  ).map((checkbox) => checkbox.value).sort();

  if (sourceIds.length === 0) {
    updateStatus('Selecciona al menos una lista o la Watchlist.');
    return;
  }

  const cacheKey = `letterboxd_data_${username}_${sourceIds.join('_')}`;
  if (!forceRefresh) {
    const savedData = localStorage.getItem(cacheKey);
    if (savedData) {
      try {
        const parsed = JSON.parse(savedData);
        if (parsed.length === 0 || parsed[0].runtime !== undefined) {
          moviesData = parsed;
          renderProvidersFilter();
          renderMovies();
          updateStatus('');
          return;
        }
      } catch (e) {
        localStorage.removeItem(cacheKey);
      }
    }
  }

  try {
    const rawSlugs = new Set();
    for (const sourceId of sourceIds) {
      if (sourceId === 'watchlist') {
        updateStatus('Obteniendo Watchlist de Letterboxd...');
        const response = await fetch(`/api/watchlist?username=${encodeURIComponent(username)}`);
        if (!response.ok) throw new Error(`Error en Watchlist (${response.status})`);
        const data = await response.json();
        (data.watchlist || []).forEach((slug) => rawSlugs.add(slug));
      } else {
        const listSlug = sourceId.slice('list:'.length);
        updateStatus(`Obteniendo películas de la lista "${listSlug}"...`);
        const params = new URLSearchParams({ action: 'films', username, list: listSlug });
        const response = await fetch(`/api/lists?${params}`);
        if (!response.ok) throw new Error(`Error en la lista "${listSlug}" (${response.status})`);
        const data = await response.json();
        (data.films || []).forEach((slug) => rawSlugs.add(slug));
      }
    }

    const slugs = Array.from(rawSlugs);
    if (slugs.length === 0) {
      moviesData = [];
      localStorage.setItem(cacheKey, JSON.stringify(moviesData));
      renderProvidersFilter();
      renderMovies();
      updateStatus('No se encontraron películas en la selección.');
      return;
    }

    const localMappings = getLocalMappings();
    const slugsToMap = slugs;
    const unresolvedSlugs = [];

    if (slugsToMap.length > 0) {
      const batchSize = 5;
      for (let i = 0; i < slugsToMap.length; i += batchSize) {
        const batch = slugsToMap.slice(i, i + batchSize);
        updateStatus(`Mapeando TMDB IDs (${i + 1} de ${slugsToMap.length})...`);

        const resMap = await fetch('/api/tmdb-id', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slugs: batch })
        });

        if (!resMap.ok) throw new Error(`Error en mapeo TMDB (${resMap.status})`);

        const mapData = await resMap.json();
        const batchResults = {};

        (mapData.unresolved || []).forEach(item => {
          if (item.film_query) unresolvedSlugs.push(item.film_query);
        });

        (mapData.mapping || []).forEach(item => {
          const key = item.lboxd_query || item.film_query;
          if (key) batchResults[key] = item.tmdb_id;
        });

        saveLocalMappings(batchResults);
      }
    }

    const updatedMappings = getLocalMappings();
    const mappedItems = slugs
      .filter(slug => updatedMappings[slug])
      .map(slug => ({ lboxd_query: slug, tmdb_id: updatedMappings[slug] }));

    updateStatus('Cargando detalles de TMDB y streaming...');
    
    const fetchedMoviesMap = new Map();
    const tmdbBatchSize = 5;

    for (let i = 0; i < mappedItems.length; i += tmdbBatchSize) {
      const chunk = mappedItems.slice(i, i + tmdbBatchSize);
      updateStatus(`Cargando TMDB info (${i + 1} de ${mappedItems.length})...`);

      const chunkResults = await Promise.all(
        chunk.map(async (item) => {
          try {
            const [detailsRes, provRes] = await Promise.all([
              fetch(`/api/tmdb?endpoint=details&tmdb_id=${item.tmdb_id}`),
              fetch(`/api/tmdb?endpoint=providers&tmdb_id=${item.tmdb_id}`)
            ]);

            if (!detailsRes.ok || !provRes.ok) return null;

            const details = await detailsRes.json();
            const provData = await provRes.json();

            const arProviders = provData.results && provData.results.AR && provData.results.AR.flatrate
              ? provData.results.AR.flatrate
              : [];

            arProviders.sort((a, b) => a.display_priority - b.display_priority);

            return {
              slug: item.lboxd_query,
              tmdb_id: item.tmdb_id,
              title: details.title,
              poster_path: details.poster_path,
              runtime: typeof details.runtime === 'number' ? details.runtime : 0,
              genres: details.genres || [],
              providers: arProviders
            };
          } catch (e) {
            return null;
          }
        })
      );

      chunkResults.forEach(res => {
        if (res && !fetchedMoviesMap.has(res.tmdb_id)) {
          fetchedMoviesMap.set(res.tmdb_id, res);
        }
      });
    }

    moviesData = Array.from(fetchedMoviesMap.values());
    localStorage.setItem(cacheKey, JSON.stringify(moviesData));
    renderProvidersFilter();
    renderMovies();
    updateStatus(unresolvedSlugs.length > 0
      ? `${unresolvedSlugs.length} películas no se pudieron vincular con TMDB.`
      : '');

  } catch (err) {
    updateStatus(`Error: ${err.message}`);
  }
}

function updateStatus(msg) {
  document.getElementById('statusMessage').innerText = msg;
}

function renderProvidersFilter() {
  const container = document.getElementById('streamingFilters');
  container.innerHTML = '';

  const providersMap = new Map();
  moviesData.forEach(m => {
    m.providers.forEach(p => {
      if (!providersMap.has(p.provider_id)) {
        providersMap.set(p.provider_id, p);
      }
    });
  });

  providersMap.forEach((p) => {
    const btn = document.createElement('button');
    btn.className = 'provider-btn';
    btn.title = p.provider_name;
    btn.setAttribute('aria-label', p.provider_name);
    btn.innerHTML = `<img src="${TMDB_IMAGE_BASE}${p.logo_path}" alt="${p.provider_name}">`;
    
    btn.addEventListener('click', () => {
      if (selectedProviders.includes(p.provider_id)) {
        selectedProviders = selectedProviders.filter(id => id !== p.provider_id);
        btn.classList.remove('active');
      } else {
        selectedProviders.push(p.provider_id);
        btn.classList.add('active');
      }
      renderMovies();
    });
    container.appendChild(btn);
  });
}

function renderMovies() {
  const grid = document.getElementById('movieGrid');
  grid.innerHTML = '';

  const minRuntime = parseInt(document.getElementById('minRuntime').value, 10);
  const maxRuntime = parseInt(document.getElementById('maxRuntime').value, 10);

  moviesData.forEach(m => {
    const hasProvider = selectedProviders.length === 0 || 
      m.providers.some(p => selectedProviders.includes(p.provider_id));

    // Evaluacion segura del runtime frente a undefined/null
    const runtimeVal = typeof m.runtime === 'number' ? m.runtime : 0;
    const matchRuntime = runtimeVal >= minRuntime && (maxRuntime === 240 || runtimeVal <= maxRuntime);

    if (hasProvider && matchRuntime) {
      const card = document.createElement('div');
      card.className = 'movie-card';

      let providersHtml = m.providers.map(p => 
        `<img src="${TMDB_IMAGE_BASE}${p.logo_path}" title="${p.provider_name}" alt="${p.provider_name}">`
      ).join('');

      card.innerHTML = `
        <img class="poster" src="${TMDB_IMAGE_BASE}${m.poster_path}" alt="${m.title}">
        <div class="movie-info">
          <h4>${m.title}</h4>
          <p><small>${runtimeVal ? runtimeVal + ' min' : 'S/D'}</small></p>
          <div class="providers-list">${providersHtml}</div>
        </div>
      `;
      grid.appendChild(card);
    }
  });
}