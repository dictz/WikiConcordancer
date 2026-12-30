# WikiConcordancer

An offline concordancer and search tool for local text corpora and Wikipedia dumps in **JSONL** format. It runs completely in the browser as a single standalone HTML file with zero server requirements or external dependencies.

---

## Key Features

* **Streaming Search for Massive Files:** Files are never loaded entirely into RAM. Reading is performed in byte chunks via the standard browser `File.slice()` API (the initial chunk is 256 KB for instant first hits, followed by 2 MB chunks paginated by 20 results at a time).
* **4 Search Modes:**
  * **Text** — exact substring matching.
  * **Starts with** — matches words/phrases beginning with the query (respecting Unicode whitespace and punctuation boundaries).
  * **Word** — matches whole words/phrases along word boundaries.
  * **Regex** — full regular expression search (with protection against empty-string matches).
* **Additional Filters:**
  * *One match per article* — limits results to the first match per article (or shows every occurrence in the text when unchecked).
  * *Case sensitive* — toggles case sensitivity.
* **Keyword-in-Context (KWIC) Snippets:** Displays surrounding context around each match with highlighted search terms.
* **Full Article Viewer & Match Navigator:**
  * Reads individual articles directly by their exact byte offset and byte length in the file.
  * Highlights all occurrences across the article and provides a floating `▲ / ▼` counter bar to jump smoothly between matches.
* **Automatic Wikipedia Language Detection:** When the filename contains a `[code]wiki` pattern (case-insensitive, e.g., `enwiki-latest.jsonl`, `ruwiki.jsonl`, `SimpleWiki.jsonl`), an **Open online ↗** button appears in the article header to open the original Wikipedia page.
* **Local Reading History (IndexedDB):**
  * Bound to the exact filename and byte size of the opened `.jsonl` file (re-selecting the same file automatically restores its history).
  * Stores up to 1,000 entries per file (and up to 2,500 entries globally across all files), supporting both selective and bulk deletion.
* **Responsive UI & Accidental Exit Protection:**
  * Supports system light and dark themes (`light dark`).
  * Intercepts the system Back button (via the `#app` URL hash and confirmation modal) and triggers a `beforeunload` warning when closing or refreshing a tab with an active file.

---

## Input File Format (JSONL)

The input must be a **JSON Lines** (`.jsonl` / `.ndjson`) text file where each line is a valid JSON object containing the following two fields:

| Field | Type | Description |
| :--- | :--- | :--- |
| `ti` | `string` | Article title |
| `te` | `string` | Full plain-text body (paragraphs separated by `\n`) |

### Example File Content

```json
{"ti": "Ryazan", "te": "Ryazan is a city and the administrative center of Ryazan Oblast, Russia.\nIt is located on the right bank of the Oka River."}
{"ti": "Oka", "te": "The Oka is a river in central Russia, the largest right tributary of the Volga."}
```

---

## Preparing & Converting a Wikipedia Dump (XML → JSONL)

The project includes a streaming PHP converter (`converter.php`) that transforms an official Wikipedia XML dump into a clean `.jsonl` file without exhausting memory [0.1.2].

### What the Converter Does
* Streams XML via `XMLReader` (handles dumps tens of gigabytes in size, including running on Android via `local-php-shell`) [0.1.2].
* Skips non-article namespaces (`ns != 0`), redirects, and disambiguation pages [0.1.2].
* Strips wikitext markup: removes templates, tables, `<ref>` footnotes, HTML tags, file/category links, trailing sections (*See also*, *References*, *External links*, etc.), and normalizes CJK language variants (`-{...}-`) [0.1.2].
* Streams real-time conversion progress directly to your browser [0.1.2].

### Step-by-Step Guide

1. **Download a Wikipedia Dump:**
   * Go to [dumps.wikimedia.org](https://wikimedia.org) and choose your language edition (e.g., `enwiki` or `ruwiki`).
   * Download the multistream/articles archive named `[code]wiki-latest-pages-articles.xml.bz2` (for example, `enwiki-latest-pages-articles.xml.bz2`).
2. **Extract the Archive:**
   * Decompress the `.bz2` archive into a plain `.xml` file (e.g., `enwiki-latest-pages-articles.xml`) and place it in the same directory as the PHP converter script [0.1.2].
3. **Configure Parameters at the Top of the PHP Script:**
   Open the converter script and adjust the paths and options [0.1.2]:
   ```php
   // Path to the uncompressed XML dump
   $INPUT_FILE  = __DIR__ . '/enwiki-latest-pages-articles.xml';

   // Output filename (keep [code]wiki in the name for automatic language detection)
   $OUTPUT_FILE = __DIR__ . '/enwiki.jsonl';

   // Wikipedia language code ('en', 'ru', 'zh', etc.) or '' to auto-detect from filename
   $LANG_ID     = '';

   // Limit saved articles for a quick test run (0 = no limit, convert the entire dump)
   $TEST_LIMIT  = 0;
   ```
4. **Run the Conversion:**
   * Open the script in your browser via a local PHP server (`local-php-shell`, XAMPP, OpenServer, or `php -S localhost:8000`) [0.1.2].
   * Wait until `[100.0%]` completion appears — your ready-to-use `enwiki.jsonl` file will be saved next to the script [0.1.2].

> **Converter Requirements:** PHP 8.0+ with the `xmlreader` and `mbstring` extensions enabled [0.1.2].

---

## Quick Start

1. Open `WikiConcordancer.html` in any modern browser (Chrome, Firefox, Edge, Safari, or mobile browsers).
2. Click **Ok** on the startup welcome dialog.
3. Click **Select JSONL file** and choose your local `.jsonl` file.
4. Enter a query, pick a search mode, and press **Search** (or `Enter`).

---

## Technical Requirements

* Any modern browser supporting ES2020+, `Blob.slice().arrayBuffer()`, `TextDecoder('utf-8')`, `IndexedDB`, and regular expressions with the `/u` flag and Unicode Property Escapes (`\p{P}`).
* No installation, build step, or internet connection is required for the concordancer itself (internet access is only needed if you click **Open online ↗**).
