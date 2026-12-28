(function (global) {
  let languageDisplay;
  try {
    languageDisplay = new Intl.DisplayNames(['en'], { type: 'language' });
  } catch (error) {
    languageDisplay = null;
  }

  function dateOnly(value) {
    if (typeof value !== 'string' || value.length < 10) return '';
    const date = value.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
  }

  function earliestDate(releases, type) {
    return releases
      .filter((release) => Number(release.type) === type)
      .map((release) => dateOnly(release.release_date))
      .filter(Boolean)
      .sort()[0] || '';
  }

  function normalizeMovie(response, slug) {
    const theatricalDates = {};
    const digitalDates = [];
    const releaseCountries = response.release_dates && response.release_dates.results
      ? response.release_dates.results
      : [];

    releaseCountries.forEach((country) => {
      const releases = Array.isArray(country.release_dates) ? country.release_dates : [];
      const theatricalDate = earliestDate(releases, 3);
      if (theatricalDate && country.iso_3166_1) {
        theatricalDates[country.iso_3166_1] = theatricalDate;
      }

      releases.forEach((release) => {
        if (Number(release.type) === 4 || Number(release.type) === 5) {
          const digitalDate = dateOnly(release.release_date);
          if (digitalDate) digitalDates.push(digitalDate);
        }
      });
    });

    const providersByCountry = {};
    const providerResults = response['watch/providers'] && response['watch/providers'].results
      ? response['watch/providers'].results
      : {};

    Object.keys(providerResults).forEach((countryCode) => {
      const flatrate = providerResults[countryCode].flatrate;
      if (!Array.isArray(flatrate)) return;
      providersByCountry[countryCode] = flatrate.map((provider) => ({
        provider_id: provider.provider_id,
        provider_name: provider.provider_name,
        logo_path: provider.logo_path,
        display_priority: provider.display_priority
      }));
    });

    return {
      slug,
      tmdb_id: response.id,
      title: response.title || '',
      original_title: response.original_title || '',
      release_date: dateOnly(response.release_date),
      digitalDate: digitalDates.sort()[0] || '',
      theatricalDates,
      poster_path: response.poster_path || '',
      runtime: Number(response.runtime) || 0,
      genres: Array.isArray(response.genres)
        ? response.genres.map((genre) => ({ id: genre.id, name: genre.name }))
        : [],
      original_language: response.original_language || '',
      origin_country: Array.isArray(response.origin_country) ? response.origin_country : [],
      overview: response.overview || '',
      tagline: response.tagline || '',
      status: response.status || '',
      vote_average: Number(response.vote_average) || 0,
      providersByCountry
    };
  }

  function languageName(code) {
    if (!code) return 'Desconocido';
    const normalized = code.toLowerCase();
    const specialNames = {
      cn: 'Chinese',
      sh: 'Serbo-Croatian',
      xx: 'No linguistic content',
      zxx: 'No linguistic content'
    };
    if (specialNames[normalized]) return specialNames[normalized];
    if (!languageDisplay) return normalized.toUpperCase();

    try {
      const name = languageDisplay.of(normalized);
      return name && name.toLowerCase() !== normalized ? name : normalized.toUpperCase();
    } catch (error) {
      return normalized.toUpperCase();
    }
  }

  function formatDate(value) {
    const date = dateOnly(value);
    if (!date) return 'Sin fecha';
    return new Intl.DateTimeFormat('es-AR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    }).format(new Date(`${date}T00:00:00Z`));
  }

  function today() {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
  }

  function filterAndSort(movies, options) {
    const includedGenres = [];
    const excludedGenres = [];
    options.genreStates.forEach((state, id) => {
      if (state === 'include') includedGenres.push(Number(id));
      if (state === 'exclude') excludedGenres.push(Number(id));
    });

    const includedOrigins = [];
    const excludedOrigins = [];
    options.originStates.forEach((state, code) => {
      if (state === 'include') includedOrigins.push(code);
      if (state === 'exclude') excludedOrigins.push(code);
    });

    const includedLanguages = [];
    const excludedLanguages = [];
    options.languageStates.forEach((state, code) => {
      if (state === 'include') includedLanguages.push(code);
      if (state === 'exclude') excludedLanguages.push(code);
    });

    const currentDay = today();
    const filtered = movies.filter((movie) => {
      const genreIds = new Set(movie.genres.map((genre) => Number(genre.id)));
      const origins = new Set(movie.origin_country);
      const originalLanguage = String(movie.original_language || '').toLowerCase();
      const selectedProviders = movie.providersByCountry[options.country] || [];
      const theatricalDate = movie.theatricalDates[options.country] || '';

      if (includedGenres.length && !includedGenres.some((id) => genreIds.has(id))) return false;
      if (excludedGenres.some((id) => genreIds.has(id))) return false;
      if (includedOrigins.length && !includedOrigins.some((code) => origins.has(code))) return false;
      if (excludedOrigins.some((code) => origins.has(code))) return false;
      if (includedLanguages.length && !includedLanguages.includes(originalLanguage)) return false;
      if (excludedLanguages.includes(originalLanguage)) return false;
      if (
        options.providers.size > 0 &&
        !selectedProviders.some((provider) => options.providers.has(Number(provider.provider_id)))
      ) return false;
      if (options.maxRuntime < 240 && movie.runtime > options.maxRuntime) return false;
      if (options.releasedDigital && (!movie.digitalDate || movie.digitalDate > currentDay)) return false;
      if (options.releasedTheatrically && (!theatricalDate || theatricalDate > currentDay)) return false;
      return true;
    });

    const getReleaseDate = (movie) =>
      movie.theatricalDates[options.country] || movie.release_date || movie.digitalDate || '';
    const compareDate = (left, right, direction, selector) => {
      const leftDate = selector(left);
      const rightDate = selector(right);
      if (!leftDate && !rightDate) return 0;
      if (!leftDate) return 1;
      if (!rightDate) return -1;
      return direction * leftDate.localeCompare(rightDate);
    };

    return filtered.sort((left, right) => {
      switch (options.sortOrder) {
        case 'release_asc':
          return compareDate(left, right, 1, getReleaseDate);
        case 'digital_desc':
          return compareDate(left, right, -1, (movie) => movie.digitalDate);
        case 'theater_desc':
          return compareDate(left, right, -1, (movie) => movie.theatricalDates[options.country] || '');
        case 'runtime_asc':
          return left.runtime - right.runtime;
        case 'runtime_desc':
          return right.runtime - left.runtime;
        case 'title_asc':
          return left.title.localeCompare(right.title);
        case 'title_desc':
          return right.title.localeCompare(left.title);
        case 'release_desc':
        default:
          return compareDate(left, right, -1, getReleaseDate);
      }
    });
  }

  global.MovieData = {
    dateOnly,
    filterAndSort,
    formatDate,
    languageName,
    normalizeMovie,
    today
  };
})(window);
