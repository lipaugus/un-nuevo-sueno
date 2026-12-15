const cheerio = require('cheerio');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function fetchLetterboxdPage(url) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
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

module.exports = async (req, res) => {
  const { username, action, list } = req.query;

  if (!validUsername(username)) {
    return res.status(400).json({ error: 'Nombre de usuario inválido o requerido' });
  }

  if (action !== 'discover' && action !== 'films') {
    return res.status(400).json({ error: 'Acción inválida' });
  }

  if (action === 'films' && (typeof list !== 'string' || !/^[A-Za-z0-9-]+$/.test(list))) {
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

    const firstPage = await fetchLetterboxdPage(
      `https://letterboxd.com/${username}/list/${list}/page/1/`
    );
    const lastPage = getLastPage(firstPage);
    const filmQueries = new Set();

    for (let page = 1; page <= lastPage; page++) {
      const $ = page === 1
        ? firstPage
        : await fetchLetterboxdPage(
          `https://letterboxd.com/${username}/list/${list}/page/${page}/`
        );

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
