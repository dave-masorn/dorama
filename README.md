# DoRaMa432

A minimalist, dark-cinema personal watchlist for saving drama/series episode links on your phone or laptop and watching them later on your Smart TV.

## Features

- **Minimalist Poster Library**: Filter by `All`, `Watching`, `Plan to Watch`, or `Watched`, plus instant search.
- **Dedicated Episode Pages**: Clicking an episode opens its own page containing:
  - **Embedded Media Player** when the link is embeddable (Google Drive, YouTube, Bilibili, Dailymotion, Vimeo, OK.ru, direct `.mp4`/`.webm` files, or `/embed/` URLs).
  - **Raw Link (URL)** always visible and clickable to open in a new tab, plus one-click Copy URL and Prev/Next episode navigation.
- **Movies & Sequels**: Add a drama as a **Movie**. Sequels like `Drive 1`, `Drive 2` are added as separate movie entries and grouped under `Drive` in the library. Movie links are added with the same quick-add form as episodes (**Add Movie Link**) and show up as a list of **Movie Links** you can open, edit, and delete (each link opens the same player page as an episode).
- **Smart TV Friendly**: Zero login needed on the TV, high-contrast dark theme, and clear focus rings for remote/keyboard navigation.
- **FPic Embeds**: Paste an fpic embed iframe snippet (e.g. `<iframe src="https://fpic.cc/embed/TOKEN?autoplay=1" ...></iframe>`) on an episode/movie link and it plays in the built-in player. The bundled `fpic-ads.user.js` userscript removes the fpic embed's built-in ads (no URL parameter exists for that).
- **GitHub Pages + Direct JSON Sync**: Pure HTML/CSS/JS with no build step. Connect a repo-scoped GitHub Personal Access Token on your phone/laptop to commit changes directly to `data/dramas.json`.

## FPic Embeds (no ads)

The fpic embed (`https://fpic.cc/embed/...`) builds its config from a server-side token, so there is **no URL query parameter** that turns the ads off. To remove the ads, install the userscript `fpic-ads.user.js`. It runs at `document-start`, intercepts the `window.pConf = {...}` assignment (the config arrives via XHR and is consumed immediately), strips the ad keys (`showIframeAds`, `visitAdsOnplay`, `vastAds` schedule), sets `disableDirectAds = true`, `directAdsLink = '#'`, and `vastAds = {}` (an empty object — the embed's own code requires `vastAds` to be an object), and hides the ad DOM (`#directAds` / `#iframeAds`).

- **Tampermonkey / Violentmonkey**: create a new script and paste the contents of `fpic-ads.user.js` (or install it from a userscript manager extension, since the file is in this repo). It auto-installs on `https://fpic.cc/embed/*` and runs at `document-start`.
- **Alternative**: on the fpic embed page, click the embed's built-in **×** (`#closeAds`) button if an ad appears.

To use an fpic embed on an episode/movie page: paste the iframe snippet, e.g.

```html
<iframe src="https://fpic.cc/embed/WeFFmsCZ?autoplay=1" class="aspect-video w-full" allowfullscreen="" allow="autoplay; encrypted-media; picture-in-picture;"></iframe>
```

The link is recognized as an fpic embed and plays in the page's built-in iframe player.

## Setup on GitHub Pages

1. Push this folder to your GitHub repository:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: simD2Wlink"
   git branch -M main
   git remote add origin https://github.com/dave-masorn/dorama.git
   git push -u origin main
   ```
2. In your GitHub repo (`dave-masorn/dorama`), go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to `Deploy from a branch`, select `main` and `/ (root)`, and click **Save**.
4. Open `https://dave-masorn.github.io/dorama/` on your Smart TV browser and bookmark it.

## Enable One-Click Sync (Phone / Laptop → Smart TV)

1. On GitHub, go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Under **Repository access**, select **Only select repositories** → choose `dorama`.
3. Under **Repository permissions**, set **Contents** to **Read and write**.
4. Generate the token, open `https://dave-masorn.github.io/dorama/` on your phone or laptop, click **Sync** in the top bar, and paste your token (username `dave-masorn` and repo `dorama` will auto-fill).
5. Every drama or episode you add will now commit straight to `data/dramas.json`. On your Smart TV, just reload (or click **Refresh**) to see the new links.

> Your token is stored only in `localStorage` on the device where you enter it — it is never committed to the repository.
