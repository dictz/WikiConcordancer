# WikiConcordancer — Offline Full-Text Wikipedia Search for Android

**WikiConcordancer** is a free offline app for searching the full text of Wikipedia directly on your Android smartphone without an internet connection.

Unlike traditional offline readers that only search article titles, a concordancer scans **the entire text of every article** and displays matching phrases right in their surrounding context. This makes it ideal for studying, linguistic research, fact-checking, or finding specific quotes, names, and terms while traveling or offline.

---

## Key Features

- **See Words in Context:** Instead of just article titles, you get readable text snippets with your search term highlighted.
- **Flexible Search Modes:**
  - **Text** — matches any substring or phrase (for example, searching for *"astro"* finds *"astronomy"*, *"astronaut"*, and *"astrophysics"*).
  - **Starts with** — matches only at the beginning of a word or sentence (great for searching by word roots or prefixes).
  - **Word** — matches a whole word or exact phrase, filtering out partial matches inside longer words.
  - **Regex** — full regular expression pattern search for advanced queries.
- **Comfortable Full-Article Reader:** Open any matched article in full in a fraction of a second. Every occurrence is highlighted inside the article, and floating **▲ / ▼** buttons in the bottom-right corner let you jump smoothly from one match to the next. When you are back online, a single tap opens the original page on live Wikipedia.
- **Automatic Reading History:** Keeps up to 1,000 recently viewed articles along with the search query used to find them, so you can easily revisit them later.
- **Light & Dark Themes:** Automatically adapts to your phone's system theme.

---

## Where to Download & How to Install

The app runs inside the **HtmlShell** container for Android (requires an `arm64-v8a` device running Android 7.0+). Installation takes just three simple steps:

### Step 1. Download the Files
1. Download and install the **HtmlShell** APK on your phone from its GitHub Releases page:
   - HtmlShell repository: `https://github.com/dictz/html-shell`
   - Direct link to Releases: `https://github.com/dictz/html-shell/releases`
2. Download the **WikiConcordancer** archive from its GitHub repository:
   - WikiConcordancer repository: `https://github.com/dictz/WikiConcordancer`
   - Click the green **Code → Download ZIP** button.

### Step 2. Import WikiConcordancer into HtmlShell
1. On your phone's home screen, **press and hold the HtmlShell icon** until the app shortcut menu pops up.
2. Tap **Import from ZIP**.
3. Select the downloaded **WikiConcordancer** `.zip` file. Within seconds, the app will be installed and ready to use.

### Step 3. Download a Wikipedia Database
1. Open **HtmlShell**. On first launch, the **Databases** screen will open automatically.
2. Tap **Manage Dumps** (or **Open WikiDumpManager**).
3. Pick your preferred language (for example, `en` for English or `ru` for Russian) and tap **Download**.
   > **Tip:** Wikipedia databases are large (ranging from hundreds of megabytes to several gigabytes), so downloading over Wi-Fi is recommended. You can pause a download at any time or tap **Build Partial** to start searching the portion already downloaded.
4. Once the database finishes building, press your phone's **Back** button to return to the concordancer.

---

## How to Use

1. **Select a Language:** On the **Databases** screen, tap a downloaded database to open the main search screen. You can switch languages later by tapping the language badge (e.g., `EN`) to the left of the search bar or via the top **☰** menu.
2. **Search:**
   - Type a word or phrase into the top search bar and tap **Search**.
   - Initial matches appear almost immediately. To stop scanning early, tap **Stop**.
   - Below the search bar, choose your search mode (**Text**, **Starts with**, **Word**, or **Regex**), toggle **Case sensitive**, or uncheck **One match per article** if you want to see every occurrence within the same article.
3. **Load More Results:** Results are displayed 20 snippets at a time. At the bottom of the list, tap **Search further** (which also shows the percentage of the database scanned so far) to continue searching.
4. **Read Full Articles & View History:**
   - Tap **Open full article →** below any snippet to read the complete article and step through highlighted matches using the **▲ / ▼** buttons.
   - To view your previously opened articles, tap the **☰** menu button in the top-left corner and select **History**.
