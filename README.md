# DoRaMa432

A minimalist, dark-cinema personal watchlist for saving drama/series episode links on your phone or laptop and watching them later on your Smart TV.

## Features

- **Minimalist Poster Library**: Filter by `All`, `Watching`, `Plan to Watch`, or `Watched`, plus instant search.
- **Dedicated Episode Pages**: Clicking an episode opens its own page containing:
  - **Embedded Media Player** when the link is embeddable (Google Drive, YouTube, Bilibili, Dailymotion, Vimeo, OK.ru, direct `.mp4`/`.webm` files, or `/embed/` URLs).
  - **Raw Link (URL)** always visible and clickable to open in a new tab, plus one-click Copy URL and Prev/Next episode navigation.
- **Movies & Sequels**: Add a drama as a **Movie**. Sequels like `Drive 1`, `Drive 2` are added as separate movie entries and grouped under `Drive` in the library. Movie links are added with the same quick-add form as episodes (**Add Movie Link**) and show up as a list of **Movie Links** you can open, edit, and delete (each link opens the same player page as an episode).
- **Smart TV Friendly**: Zero login needed on the TV, high-contrast dark theme, and clear focus rings for remote/keyboard navigation.
- **GitHub Pages + Direct JSON Sync**: Pure HTML/CSS/JS with no build step. Connect a repo-scoped GitHub Personal Access Token on your phone/laptop to commit changes directly to `data/dramas.json`.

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
