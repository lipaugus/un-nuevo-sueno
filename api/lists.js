const cheerio = require('cheerio');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let refreshRequestId = 0;

function getLastPage($) {
  let lastPage = 1;

  $('.pagination .paginate-pages li').each((_, item) => {
    const pageLink = $(item).find('a').attr('href');
    const pageText = $(item).text().trim();
    const hrefMatch = pageLink && pageLink.match(/\/page\/(\d+)\/?/);
    const textPage = /^\d+$/.test(pageText) ? Number(pageText) : 1;
    const linkedPage = hrefMatch ? Number(hrefMatch[1]) : 1;
    lastPage = Math.max(lastPage, textPage, linkedPage);
  });

  return lastPage;
}

async function fetchLetterboxdPage(url, forceFresh = false) {
  const requestUrl = new URL(url);
  if (forceFresh) {
    requestUrl.searchParams.set('_refresh', `${Date.now()}-${++refreshRequestId}`);
  }

  const response = await fetch(requestUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Cache-Control': 'no-cache, no-store',
      Pragma: 'no-cache'
    }
  });

  if (!response.ok) {
    const error = new Error('Error al consultar Letterboxd');
    error.status = response.status;
    throw error;
  }

  return cheerio.load(await response.text());
}

function validUsername(username) {
  return typeof username === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(username);
}

function validListHost(url) {
  return url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    ['boxd.it', 'www.boxd.it', 'letterboxd.com', 'www.letterboxd.com'].includes(url.hostname);
}

function listIdentity(url) {
  if (!validListHost(url)) return null;
  const match = url.pathname.match(/^\/([^/]+)\/list\/([A-Za-z0-9-]+)(?:\/page\/\d+)?\/?$/);
  if (!match || !validUsername(match[1])) return null;
  return { owner: match[1], slug: match[2] };
}

function listFromRequest(url, username, list) {
  if (typeof url === 'string' && url.length <= 2048) {
    try {
      const target = new URL(url);
      const identity = listIdentity(target);
      if (!identity) return null;
      target.pathname = `/${identity.owner}/list/${identity.slug}/`;
      target.search = '';
      target.hash = '';
      return { ...identity, baseUrl: target.href };
    } catch (error) {
      return null;
    }
  }

  if (!validUsername(username) || typeof list !== 'string' || !/^[A-Za-z0-9-]+$/.test(list)) {
    return null;
  }
  return {
    owner: username,
    slug: list,
    baseUrl: `https://letterboxd.com/${username}/list/${list}/`
  };
}

async function resolveShortListUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) {
    const error = new Error('Enlace corto inválido o requerido');
    error.status = 400;
    throw error;
  }

  let target;
  try {
    target = new URL(value);
  } catch (error) {
    const invalidUrl = new Error('Enlace corto inválido');
    invalidUrl.status = 400;
    throw invalidUrl;
  }

  if (
    target.protocol !== 'https:' ||
    !['boxd.it', 'www.boxd.it'].includes(target.hostname) ||
    target.username ||
    target.password ||
    target.port ||
    !/^\/[A-Za-z0-9]+\/?$/.test(target.pathname)
  ) {
    const invalidUrl = new Error('Solo se aceptan enlaces HTTPS válidos de boxd.it');
    invalidUrl.status = 400;
    throw invalidUrl;
  }

  for (let redirectCount = 0; redirectCount <= 5; redirectCount++) {
    const response = await fetch(target.href, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || redirectCount === 5) {
        const redirectError = new Error('El enlace corto tiene demasiadas redirecciones o no es válido');
        redirectError.status = 502;
        throw redirectError;
      }

      const nextTarget = new URL(location, target);
      if (!validListHost(nextTarget)) {
        const redirectError = new Error('El enlace corto redirige a un destino no permitido');
        redirectError.status = 400;
        throw redirectError;
      }
      target = nextTarget;
      continue;
    }

    if (!response.ok) {
      const upstreamError = new Error(`Letterboxd respondió ${response.status} al resolver la lista`);
      upstreamError.status = 502;
      throw upstreamError;
    }

    let identity = listIdentity(target);
    if (!identity) {
      const $ = cheerio.load(await response.text());
      const canonicalHref = $('link[rel="canonical"]').attr('href');
      if (canonicalHref) {
        try {
          identity = listIdentity(new URL(canonicalHref, target));
        } catch (error) {
          identity = null;
        }
      }
    }

    if (!identity) {
      const notList = new Error('El enlace no redirige a una lista pública de Letterboxd');
      notList.status = 404;
      throw notList;
    }

    return identity;
  }

  const redirectError = new Error('No se pudo resolver el enlace corto');
  redirectError.status = 502;
  throw redirectError;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const { username, action, list, url } = req.query;

  if (action === 'resolve') {
    try {
      const identity = await resolveShortListUrl(url);
      return res.status(200).json(identity);
    } catch (error) {
      return res.status(error.status || 502).json({ error: error.message });
    }
  }

  if (action === 'discover' && !validUsername(username)) {
    return res.status(400).json({ error: 'Nombre de usuario inválido o requerido' });
  }

  if (action !== 'discover' && action !== 'films') {
    return res.status(400).json({ error: 'Acción inválida' });
  }

  const requestedList = action === 'films' ? listFromRequest(url, username, list) : null;
  if (action === 'films' && !requestedList) {
    return res.status(400).json({ error: 'Lista inválida o requerida' });
  }

  try {
    if (action === 'discover') {
      const lists = new Map();
      const firstPage = await fetchLetterboxdPage(
        `https://letterboxd.com/${username}/lists/page/1/`
      );
      const lastPage = getLastPage(firstPage);

      for (let page = 1; page <= lastPage; page++) {
        const $ = page === 1
          ? firstPage
          : await fetchLetterboxdPage(`https://letterboxd.com/${username}/lists/page/${page}/`);

        $('.masthead h2.name.prettify a').each((_, element) => {
          const href = $(element).attr('href');
          const title = $(element).text().trim();
          if (!href || !title) return;

          let pathname;
          try {
            const url = new URL(href, 'https://letterboxd.com');
            if (url.hostname !== 'letterboxd.com') return;
            pathname = url.pathname;
          } catch (error) {
            return;
          }

          const parts = pathname.split('/').filter(Boolean);
          if (
            parts.length !== 3 ||
            parts[0].toLowerCase() !== username.toLowerCase() ||
            parts[1] !== 'list' ||
            !/^[A-Za-z0-9-]+$/.test(parts[2])
          ) {
            return;
          }

          lists.set(parts[2], { id: parts[2], title });
        });

        if (page < lastPage) await sleep(500);
      }

      return res.status(200).json({ lists: Array.from(lists.values()) });
    }

    const { baseUrl } = requestedList;
    const firstPage = await fetchLetterboxdPage(baseUrl, true);
    const lastPage = getLastPage(firstPage);
    const filmQueries = new Set();

    for (let page = 1; page <= lastPage; page++) {
      const $ = page === 1
        ? firstPage
        : await fetchLetterboxdPage(`${baseUrl}page/${page}/`, true);

      $('[data-item-slug]').each((_, element) => {
        const slug = $(element).attr('data-item-slug');
        if (slug) filmQueries.add(slug);
      });

      if (page < lastPage) await sleep(500);
    }

    return res.status(200).json({ films: Array.from(filmQueries) });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
};
