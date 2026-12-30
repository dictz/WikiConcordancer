<?php
/**
 * WikiDump XML -> JSONL Streaming Converter (Browser Edition для local-php-shell)
 * Читает распакованный XML-дамп Википедии потоково и выводит прогресс в браузер.
 */

declare(strict_types=1);

// ============================================================================
// ПАРАМЕТРЫ КОНВЕРТАЦИИ (НАСТРОЙТЕ ПОД СЕБЯ)
// ============================================================================

// Путь к входному распакованному XML-дампу Википедии
$INPUT_FILE  = __DIR__ . '/zhwiki-latest-pages-articles.xml';

// Путь к выходному несжатому файлу .jsonl
$OUTPUT_FILE = __DIR__ . '/zhwiki.jsonl';

// Код языка Википедии (влияет на CJK-нормализацию и варианты -{...}- для zh/ja/ko/yue/wuu;
// если оставить пустым '', скрипт определит язык автоматически из имени файла)
$LANG_ID     = 'zh';

// Лимит сохраняемых статей для тестовой конвертации (0 = без лимита, конвертировать весь дамп)
$TEST_LIMIT  =   0;

// ============================================================================

@ini_set('memory_limit', '1512M');
@ini_set('pcre.backtrack_limit', '10000000');
@ini_set('pcre.recursion_limit', '100000');
@ini_set('output_buffering', 'off');
@ini_set('zlib.output_compression', '0');
@ignore_user_abort(true);
@set_time_limit(55555);

while (ob_get_level() > 0) {
    @ob_end_flush();
}
@ob_implicit_flush(true);

header('Content-Type: text/html; charset=UTF-8');
header('Cache-Control: no-cache, no-store, must-revalidate');
header('X-Accel-Buffering: no');

// Стартовая HTML-оболочка + 4096 байт пробелов, чтобы мобильный браузер/WebView сразу начал рендерить вывод
echo '<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>WikiDump XML -> JSONL Converter</title>
<style>
  body {
    margin: 0;
    padding: 16px;
    background: #121212;
    color: #e6e6e6;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 13px;
    line-height: 1.5;
  }
  .line { margin: 2px 0; white-space: pre-wrap; word-break: break-all; }
  .ok   { color: #51cf66; font-weight: bold; }
  .err  { color: #ff6b6b; font-weight: bold; }
  .info { color: #4da3ff; }
</style>
</head>
<body>
<div id="log">' . str_repeat(' ', 4096) . "\n";
@flush();

function out(string $msg, string $cls = ''): void
{
    $safe = htmlspecialchars($msg, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $classAttr = $cls !== '' ? ' class="line ' . $cls . '"' : ' class="line"';
    echo "<div{$classAttr}>{$safe}</div><script>window.scrollTo(0, document.body.scrollHeight);</script>\n";
    @flush();
}

function finishPage(): void
{
    echo "</div></body></html>\n";
    @flush();
}

function formatBytes(int|float $bytes): string
{
    if ($bytes < 1024) return $bytes . ' B';
    $kb = $bytes / 1024;
    if ($kb < 1024) return sprintf('%.1f KB', $kb);
    $mb = $kb / 1024;
    if ($mb < 1024) return sprintf('%.1f MB', $mb);
    return sprintf('%.2f GB', $mb / 1024);
}

/**
 * Порт WikitextCleaner.kt для очистки вики-разметки
 */
final class WikitextCleaner
{
    private const NAMED_ENTITIES = [
        'amp' => '&', 'lt' => '<', 'gt' => '>', 'quot' => '"', 'apos' => "'",
        'nbsp' => ' ', 'mdash' => '—', 'ndash' => '–', 'laquo' => '«', 'raquo' => '»',
        'hellip' => '…', 'copy' => '©', 'reg' => '®', 'trade' => '™', 'deg' => '°',
        'minus' => '−', 'times' => '×', 'divide' => '÷', 'plusmn' => '±',
    ];

    private const NAMESPACE_PREFIX_RE = '/^(?:File|Image|Category|Media|Special|Portal|Template|Wikipedia|WP|Help|User|Talk|Module|Draft|Book|Файл|Изображение|Категория|Медиа|Служебная|Портал|Шаблон|Википедия|Справка|Участник|Обсуждение|Модуль|文件|檔案|图像|圖像|分类|分類|特殊|主题|主題|模板|维基百科|維基百科|帮助|幫助|用户|用戶|讨论|討論|模块|模塊)\s*:/iu';

    public static function cleanArticle(string $rawTitle, string $rawWikitext, string $langId): ?array
    {
        if (trim($rawWikitext) === '') {
            return null;
        }

        $leadingTrimmed = preg_replace('/^(?:\s|<!--.*?-->)*/s', '', $rawWikitext, 1) ?? $rawWikitext;
        if (preg_match('/^\s*#(?:redirect|перенаправление|重定向|重新導向|weiterleitung|redirection|redirección|redirecionamento|rinvia|patrz|перенаправлення)\b/iu', $leadingTrimmed)) {
            return null;
        }

        if (!str_contains($rawWikitext, '[[')) {
            return null;
        }

        $decodedText = self::decodeHtmlEntities($rawWikitext);
        if (preg_match('/\{\{\s*(?:disambig|disambiguation|dab|geodis|hndis|surname|given name|неоднозначность|список однофамильцев|однофамильцы|список тёзок|многозначность|другие значения|消歧义|消歧義|受限制的标题|受限制的標題|同姓氏人名|人名消歧义|人名消歧義)\b/iu', $decodedText)) {
            return null;
        }

        $isCjk = self::isCjkLanguage($langId);

        $cleanTitle = self::decodeHtmlEntities($rawTitle);
        if ($isCjk || str_contains($cleanTitle, '-{')) {
            $cleanTitle = self::cleanLanguageVariantsSafe($cleanTitle);
        }
        $cleanTitle = trim(preg_replace('/\s+/u', ' ', self::normalizeCorpusChars($cleanTitle, $isCjk)) ?? '');
        if ($cleanTitle === '') {
            return null;
        }

        $cleanText = self::cleanWikitext($decodedText, $langId);
        if (mb_strlen($cleanText, 'UTF-8') < 20) {
            return null;
        }

        return ['title' => $cleanTitle, 'text' => $cleanText];
    }

    public static function cleanWikitext(string $input, string $langId): string
    {
        $isCjk = self::isCjkLanguage($langId);
        $text = str_replace(["\r\n", "\r"], "\n", $input);
        $text = self::normalizeCorpusChars($text, $isCjk);

        if (str_contains($text, '<!--')) {
            $text = preg_replace('/<!--.{0,10000}?-->/s', '', $text) ?? $text;
        }
        if (str_contains($text, '__')) {
            $text = preg_replace('/__[\p{Lu}0-9_]{3,30}__/u', '', $text) ?? $text;
        }

        $text = preg_replace(
            '/\n+[ \t]*={2,3}[ \t]*(?:See\s+also|References|Notes|Citations|Sources|Bibliography|Further\s+reading|External\s+links|Explanatory\s+notes|См\.?\s*также|Примечания|Источники|Литература|Ссылки|Комментарии|Библиография|参见|參見|相关条目|相關條目|注释|註釋|注釋|脚注|腳註|参考资料|參考資料|资料来源|資料來源|参考文献|參考文獻|外部链接|外部連結|延伸阅读|延伸閱讀)[ \t]*={2,3}.*$/isu',
            '',
            $text
        ) ?? $text;

        if (str_contains($text, '<')) {
            $text = preg_replace('/<ref\b[^>\/]*>[^<]{0,3000}(?:<(?!\/ref\b)[^<]{0,3000})*?<\/ref>/is', '', $text) ?? $text;
            $text = preg_replace('/<\/?ref\b[^>]*>/i', '', $text) ?? $text;
            $text = preg_replace('/<(gallery|math|chem|score|timeline|graph|templatestyles|imagemap)\b[^>]*>.{0,15000}?<\/\1>/is', '', $text) ?? $text;
            $text = preg_replace('/<(templatestyles|references)\b[^>]*\/>/i', '', $text) ?? $text;

            $text = preg_replace('/<br\s*\/?>/i', "\n", $text) ?? $text;
            $text = preg_replace('/<\/p>/i', "\n\n", $text) ?? $text;
            $text = preg_replace('/<p\b[^>]*>/i', '', $text) ?? $text;
            $text = preg_replace('/<\/(?:div|li|blockquote|tr|h[1-6]|dt|dd)\s*>/i', "\n", $text) ?? $text;
            $text = preg_replace('/<\/(?:td|th)\s*>/i', ' ', $text) ?? $text;
        }

        if ($isCjk || str_contains($text, '-{')) {
            $text = self::cleanLanguageVariantsSafe($text);
        }

        if (str_contains($text, '{{')) {
            $text = self::unwrapInlineTemplates($text, $isCjk);
        }

        if (str_contains($text, '{|')) {
            $text = self::stripNestedBlocksSafe($text, '{|', '|}', 150000);
        }
        if (str_contains($text, '{{')) {
            $text = self::stripNestedBlocksSafe($text, '{{', '}}', 150000);
        }

        if ($isCjk || str_contains($text, '-{')) {
            $text = self::cleanLanguageVariantsSafe($text);
        }

        if (str_contains($text, '[[')) {
            $text = self::stripNamespaceLinksSafe($text);
            $text = preg_replace('/\[\[[^|\[\]]+\|([^\[\]]+)\]\]/u', '$1', $text) ?? $text;
            $text = preg_replace('/\[\[([^\[\]]+)\]\]/u', '$1', $text) ?? $text;
        }

        if (str_contains($text, 'http') || str_contains($text, 'ftp')) {
            $text = preg_replace('/\[https?:\/\/[^\s\]]+\s+([^\]]+)\]/i', '$1', $text) ?? $text;
            $text = preg_replace('/\[https?:\/\/[^\s\]]+\]/i', '', $text) ?? $text;
            $text = preg_replace('/\b(?:https?|ftp):\/\/[^\s<>\[\]"\'()]+/i', '', $text) ?? $text;
        }

        if (str_contains($text, '<')) {
            $text = preg_replace('/<\/?[a-zA-Z][a-zA-Z0-9\-]*(?:\s+[^<>]*)?\/?>/', '', $text) ?? $text;
        }
        if (str_contains($text, "''")) {
            $text = preg_replace("/'{2,5}/", '', $text) ?? $text;
        }

        if (str_contains($text, '==')) {
            $text = preg_replace_callback('/^[ \t]*={2,6}[ \t]*(.+?)[ \t]*={2,6}[ \t]*$/m', static function (array $m): string {
                $h = trim($m[1]);
                return $h === '' ? '' : "\n\n{$h}\n\n";
            }, $text) ?? $text;
        }

        $text = preg_replace_callback('/^[ \t]*[*#]+[ \t]*(.+?)[ \t]*$/m', static function (array $m): string {
            $item = trim($m[1]);
            return $item === '' ? '' : "• {$item}";
        }, $text) ?? $text;

        $text = preg_replace('/^[ \t]*;[ \t]*([^\n:]+?)[ \t]*:[ \t]*/m', '$1 — ', $text) ?? $text;
        $text = preg_replace('/^[ \t]*;[ \t]*/m', "\n", $text) ?? $text;
        $text = preg_replace('/^[ \t]*:+[ \t]*/m', '— ', $text) ?? $text;

        $text = self::cleanPunctuationAnomalies($text, $isCjk);
        $text = preg_replace('/[ \t]+/', ' ', $text) ?? $text;
        $text = preg_replace('/^[ \t]+|[ \t]+$/m', '', $text) ?? $text;
        $text = preg_replace('/\n{3,}/', "\n\n", $text) ?? $text;

        return trim($text);
    }

    private static function stripNamespaceLinksSafe(string $text): string
    {
        $len = strlen($text);
        $i = 0;
        $lastAppendPos = 0;
        $out = '';

        while ($i < $len) {
            if ($text[$i] === '[' && $i + 1 < $len && $text[$i + 1] === '[') {
                $head = substr($text, $i + 2, 48);
                if (preg_match(self::NAMESPACE_PREFIX_RE, $head)) {
                    $depth = 1;
                    $j = $i + 2;
                    while ($j < $len && $depth > 0) {
                        if ($text[$j] === '[' && $j + 1 < $len && $text[$j + 1] === '[') {
                            $depth++;
                            $j += 2;
                            continue;
                        }
                        if ($text[$j] === ']' && $j + 1 < $len && $text[$j + 1] === ']') {
                            $depth--;
                            $j += 2;
                            continue;
                        }
                        $j++;
                    }
                    if ($depth === 0) {
                        if ($i > $lastAppendPos) {
                            $out .= substr($text, $lastAppendPos, $i - $lastAppendPos);
                        }
                        $i = $j;
                        $lastAppendPos = $i;
                        continue;
                    }
                }
            }
            $i++;
        }

        if ($lastAppendPos < $len) {
            $out .= substr($text, $lastAppendPos);
        }
        return $out;
    }

    private static function stripNestedBlocksSafe(string $text, string $open, string $close, int $maxBlockChars = 150000): string
    {
        $openLen = strlen($open);
        $closeLen = strlen($close);
        $len = strlen($text);
        $depth = 0;
        $i = 0;
        $lastAppendPos = 0;
        $blockStartPos = 0;
        $out = '';

        while ($i < $len) {
            if ($depth === 0) {
                if (substr_compare($text, $open, $i, $openLen) === 0) {
                    if ($i > $lastAppendPos) {
                        $out .= substr($text, $lastAppendPos, $i - $lastAppendPos);
                    }
                    $depth = 1;
                    $blockStartPos = $i;
                    $i += $openLen;
                } else {
                    $i++;
                }
            } else {
                if (substr_compare($text, $open, $i, $openLen) === 0) {
                    $depth++;
                    $i += $openLen;
                } elseif (substr_compare($text, $close, $i, $closeLen) === 0) {
                    $depth--;
                    $i += $closeLen;
                    if ($depth === 0) {
                        $lastAppendPos = $i;
                    }
                } else {
                    $i++;
                }

                if ($depth > 0 && ($i - $blockStartPos) > $maxBlockChars) {
                    $out .= $open;
                    $i = $blockStartPos + $openLen;
                    $lastAppendPos = $i;
                    $depth = 0;
                }
            }
        }

        if ($depth === 0) {
            if ($lastAppendPos < $len) {
                $out .= substr($text, $lastAppendPos);
            }
        } else {
            $out .= $open;
            $tailStart = $blockStartPos + $openLen;
            if ($tailStart < $len) {
                $out .= self::stripNestedBlocksSafe(substr($text, $tailStart), $open, $close, $maxBlockChars);
            }
        }

        return $out;
    }

    private static function cleanLanguageVariantsSafe(string $text): string
    {
        $len = strlen($text);
        $out = '';
        $i = 0;
        $lastAppendPos = 0;

        while ($i < $len) {
            if ($text[$i] === '-' && $i + 1 < $len && $text[$i + 1] === '{') {
                $depth = 1;
                $start = $i + 2;
                $j = $start;

                while ($j < $len && $depth > 0) {
                    if ($text[$j] === '-' && $j + 1 < $len && $text[$j + 1] === '{') {
                        $depth++;
                        $j += 2;
                        continue;
                    }
                    if ($text[$j] === '}' && $j + 1 < $len && $text[$j + 1] === '-') {
                        $depth--;
                        if ($depth === 0) {
                            break;
                        }
                        $j += 2;
                        continue;
                    }
                    $j++;
                }

                if ($depth === 0) {
                    if ($i > $lastAppendPos) {
                        $out .= substr($text, $lastAppendPos, $i - $lastAppendPos);
                    }
                    $inner = self::cleanLanguageVariantsSafe(substr($text, $start, $j - $start));
                    $out .= self::pickPreferredZhVariant($inner);
                    $i = $j + 2;
                    $lastAppendPos = $i;
                    continue;
                }
            }
            $i++;
        }

        if ($lastAppendPos < $len) {
            $out .= substr($text, $lastAppendPos);
        }
        return $out;
    }

    private static function pickPreferredZhVariant(string $rawInner): string
    {
        $inner = trim($rawInner);
        if ($inner === '') {
            return '';
        }

        if (preg_match('/^([A-Za-z\-+;]+)\|(.*)$/s', $inner, $m)) {
            $flags = strtoupper($m[1]);
            $body = trim($m[2]);
            if (strpbrk($flags, 'HT-') !== false) {
                return '';
            }
            if (strpbrk($flags, 'RN') !== false) {
                return $body;
            }
            $inner = $body;
        }

        if (str_contains($inner, ':')) {
            $parts = explode(';', $inner);
            $fallback = null;
            foreach ($parts as $part) {
                if (preg_match('/^\s*([a-zA-Z\-]+)\s*:\s*(.+)$/s', $part, $vm)) {
                    $lang = strtolower(trim($vm[1]));
                    $val = trim($vm[2]);
                    if ($val === '') {
                        continue;
                    }
                    if ($fallback === null) {
                        $fallback = $val;
                    }
                    if ($lang === 'zh-hans' || $lang === 'zh-cn' || $lang === 'zh-sg' || $lang === 'zh') {
                        return $val;
                    }
                }
            }
            if ($fallback !== null) {
                return $fallback;
            }
        }

        return $inner;
    }

    private static function unwrapInlineTemplates(string $input, bool $isCjk): string
    {
        $text = $input;
        for ($pass = 0; $pass < 8; $pass++) {
            $prev = $text;

            $text = preg_replace('/\{\{\s*tsl\s*\|\s*[a-z\-]+\s*\|\s*[^|{}]+\|\s*([^|{}]+?)(?:\|[^{}]*)?\}\}/iu', '$1', $text) ?? $text;
            $text = preg_replace('/\{\{\s*(?:нп[1-5]?|не переведено(?:\s*[1-5])?|iw|ill|interlanguage link(?: multi)?|link-[a-z\-]+|ilh|le)\s*\|\s*([^|{}]+?)(?:\|[^{}]*)?\}\}/iu', '$1', $text) ?? $text;
            $text = preg_replace('/\{\{\s*lang-[a-z\-]+\s*\|\s*(?:1\s*=\s*)?([^|{}]+?)(?:\|[^{}]*)?\}\}/iu', '$1', $text) ?? $text;
            $text = preg_replace('/\{\{\s*lang\s*\|\s*[a-z\-]+\s*\|\s*(?:2\s*=\s*)?([^|{}]+?)(?:\|[^{}]*)?\}\}/iu', '$1', $text) ?? $text;

            if ($isCjk || stripos($text, '{{zh') !== false) {
                $text = preg_replace_callback('/\{\{\s*zh\s*\|([^{}]+)\}\}/iu', static function (array $m): string {
                    $map = [];
                    foreach (explode('|', $m[1]) as $p) {
                        $eqIdx = strpos($p, '=');
                        if ($eqIdx !== false && $eqIdx > 0) {
                            $map[trim(substr($p, 0, $eqIdx))] = trim(substr($p, $eqIdx + 1));
                        }
                    }
                    foreach (['s', 't', 'c', 'p'] as $k) {
                        if (!empty($map[$k])) {
                            return $map[$k];
                        }
                    }
                    return '';
                }, $text) ?? $text;
            }

            $text = preg_replace('/\{\{\s*(?:formatnum|число|s|val)\s*[:|]\s*([^|{}]+?)(?:\|[^{}]*)?\}\}/iu', '$1', $text) ?? $text;
            $text = preg_replace('/\{\{\s*convert\s*\|\s*([0-9.,\-–—]+)\s*\|\s*([^|{}]+?)(?:\|[^{}]*)?\}\}/iu', '$1 $2', $text) ?? $text;

            $text = preg_replace_callback(
                '/\{\{\s*(?:ДР|ДС|дата рождения|дата смерти|bd|birth date(?: and age)?|death date(?: and age)?|birth-date(?: and age)?|death-date(?: and age)?|start date(?: and age)?|end date(?: and age)?)\s*\|\s*(?:df\s*=\s*[a-z]+\s*\|\s*|mf\s*=\s*[a-z]+\s*\|\s*)?([^|{}]+?)\s*\|\s*([^|{}]+?)(?:\s*\|\s*([^|{}]+?))?(?:\|[^{}]*)?\}\}/iu',
                static function (array $m) use ($isCjk): string {
                    $p1 = trim($m[1]);
                    $p2 = trim($m[2]);
                    $p3 = isset($m[3]) ? trim($m[3]) : '';
                    if ($p3 === '') {
                        if (strlen($p1) === 4 && ctype_digit($p1) && ctype_digit($p2)) {
                            $mNum = (int)$p2;
                            return $isCjk ? "{$p1}年{$mNum}月" : sprintf('%s-%02d', $p1, $mNum);
                        }
                        return $p1 . $p2;
                    }
                    if (ctype_digit($p1) && ctype_digit($p2) && ctype_digit($p3)) {
                        $n1 = (int)$p1;
                        $n2 = (int)$p2;
                        $n3 = (int)$p3;
                        if (strlen($p1) === 4) {
                            return $isCjk ? "{$n1}年{$n2}月{$n3}日" : sprintf('%04d-%02d-%02d', $n1, $n2, $n3);
                        }
                        return $isCjk ? "{$n3}年{$n2}月{$n1}日" : sprintf('%04d-%02d-%02d', $n3, $n2, $n1);
                    }
                    return "{$p1}.{$p2}.{$p3}";
                },
                $text
            ) ?? $text;

            $text = preg_replace('/\{\{\s*(?:год|век|year|century)\s*\|\s*([^|{}]+?)(?:\|[^{}]*)?\}\}/iu', '$1', $text) ?? $text;
            $text = preg_replace('/\{\{\s*(?:nobr|nowrap|small|big|sub|sup|sic|clarify|comment|подст:[^|{}]+|врезка|цитата|начало цитаты|конец цитаты|abbr|tooltip|quote|blockquote|cquote|rquote|nihongo|ruby)\s*\|\s*(?:text\s*=\s*|1\s*=\s*)?([^|{}]+?)(?:\|[^{}]*)?\}\}/iu', '$1', $text) ?? $text;

            if ($text === $prev) {
                break;
            }
        }
        return $text;
    }

    private static function cleanPunctuationAnomalies(string $input, bool $isCjk): string
    {
        $text = self::decodeHtmlEntities($input);
        $text = self::normalizeCorpusChars($text, $isCjk);

        for ($i = 0; $i < 4; $i++) {
            $prev = $text;
            $text = preg_replace('/(?<=[\(\[（;；,，、\/])\s*(?:英语|英語|俄语|俄語|日语|日語|法语|法語|德语|德語|拉丁语|拉丁語|西班牙语|西班牙語|意大利语|義大利語|韩语|韓語|朝鲜语|朝鮮語|阿拉伯语|阿拉伯語|葡萄牙语|葡萄牙語|古希腊语|古希臘語)\s*[：:]?\s*(?=[\)\]）;；,，、\/—–\-])/u', '', $text) ?? $text;
            $text = preg_replace('/(?<=[\(\[（;；,，、\/])\s*(?:род|ум|ок|англ|рус|фр|нем|исп|ит|порт|яп|кит|лат|греч|др\.-греч|польск|укр|белор|араб|перс|тур|кор|вьет|индон|хинди|санскр|ивр|нидерл|швед|норв|дат|фин|чеш|словац|болг|серб|хорв|рум|венг|эст|латв|лит|b|d|c|ca|fl|r|lit|translit|abbr|alt|orig|pron|IPA|French|German|Spanish|Italian|Portuguese|Russian|Chinese|Japanese|Korean|Arabic|Latin|Greek|Ancient Greek|Dutch|Swedish|Norwegian|Danish|Finnish|Polish|Czech|Ukrainian|Turkish|Persian|Hindi|Sanskrit|Hebrew|Indonesian|Vietnamese|eng|en|ru|fr|de|es|it|ja|zh|la|Fr|Ger|Sp|It|Port|Rus|Zh|Jpn|Kor|Ar|Lat|Gr)\.?\s*(?=[\)\]）;；,，、\/—–\-])/iu', '', $text) ?? $text;
            $text = preg_replace('/\(\s*[\p{P}\p{S}\s]*\s*\)/u', '', $text) ?? $text;
            $text = preg_replace('/（\s*[\p{P}\p{S}\s]*\s*）/u', '', $text) ?? $text;
            $text = preg_replace('/\[\s*[\p{P}\p{S}\s]*\s*\]/u', '', $text) ?? $text;
            $text = preg_replace('/(?:«\s*»|"\s*"|„\s*“|“\s*”|\'\s*\'|「\s*」|『\s*』)/u', '', $text) ?? $text;
            if ($text === $prev) {
                break;
            }
        }

        $text = preg_replace('/([,;:])(?:\s*\1)+/u', '$1', $text) ?? $text;
        $text = preg_replace('/([，；：、])(?:\s*\1)+/u', '$1', $text) ?? $text;
        $text = preg_replace('/\(\s*[,;:]+\s*/u', '(', $text) ?? $text;
        $text = preg_replace('/\s*[,;:]+\s*\)/u', ')', $text) ?? $text;
        $text = preg_replace('/（\s*[，；：、]+\s*/u', '（', $text) ?? $text;
        $text = preg_replace('/\s*[，；：、]+\s*）/u', '）', $text) ?? $text;

        $text = preg_replace('/[ \t]+([,.;:!?%)\]»”])/u', '$1', $text) ?? $text;
        $text = preg_replace('/([(\[«“])[ \t]+/u', '$1', $text) ?? $text;
        if ($isCjk) {
            $text = preg_replace('/[ \t]*([（）「」『』，。；：、！？])[ \t]*/u', '$1', $text) ?? $text;
        }

        return $text;
    }

    private static function normalizeCorpusChars(string $input, bool $isCjk): string
    {
        $text = str_replace(["\u{0301}", "\u{00AD}", "\u{200B}", "\u{FEFF}"], '', $input);
        $text = str_replace(
            ["\u{00A0}", "\u{2000}", "\u{2001}", "\u{2002}", "\u{2003}", "\u{2004}", "\u{2005}", "\u{2006}", "\u{2007}", "\u{2008}", "\u{2009}", "\u{200A}", "\u{202F}", "\u{205F}"],
            ' ',
            $text
        );
        if (!$isCjk) {
            $text = str_replace("\u{3000}", ' ', $text);
        }
        return $text;
    }

    public static function decodeHtmlEntities(string $input): string
    {
        if (!str_contains($input, '&')) {
            return $input;
        }
        return preg_replace_callback('/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/', static function (array $m): string {
            $entity = $m[1];
            if (stripos($entity, '#x') === 0) {
                $code = intval(substr($entity, 2), 16);
                if ($code > 0 && $code <= 0x10FFFF && ($code < 0xD800 || $code > 0xDFFF)) {
                    $ch = mb_chr($code, 'UTF-8');
                    return is_string($ch) ? $ch : $m[0];
                }
                return $m[0];
            }
            if ($entity[0] === '#') {
                $code = intval(substr($entity, 1), 10);
                if ($code > 0 && $code <= 0x10FFFF && ($code < 0xD800 || $code > 0xDFFF)) {
                    $ch = mb_chr($code, 'UTF-8');
                    return is_string($ch) ? $ch : $m[0];
                }
                return $m[0];
            }
            return self::NAMED_ENTITIES[$entity]
                ?? self::NAMED_ENTITIES[strtolower($entity)]
                ?? $m[0];
        }, $input) ?? $input;
    }

    private static function isCjkLanguage(string $langId): bool
    {
        $norm = strtolower(trim($langId));
        return $norm === 'zh' || str_starts_with($norm, 'zh-') || $norm === 'ja' || $norm === 'ko' || $norm === 'yue' || $norm === 'wuu';
    }
}

// ============================================================================
// ЗАПУСК ПОТОКОВОЙ КОНВЕРТАЦИИ ПРОСТОГО XML
// ============================================================================

if (!is_file($INPUT_FILE)) {
    out("[ERROR] Входной XML-файл не найден: {$INPUT_FILE}", 'err');
    finishPage();
    exit(1);
}

$totalInputBytes = (int)filesize($INPUT_FILE);

// Автоопределение кода языка из имени файла, если не задан в шапке
if ($LANG_ID === '' && preg_match('/^([a-z0-9_-]+)wiki-/i', basename($INPUT_FILE), $lm)) {
    $LANG_ID = strtolower($lm[1]);
}

out("=== WikiDump XML -> JSONL Converter ===", 'info');
out("Входной файл:  {$INPUT_FILE} (" . formatBytes($totalInputBytes) . ")");
out("Язык корпуса:  " . ($LANG_ID !== '' ? $LANG_ID : 'auto/default'));
out("Выходной файл: {$OUTPUT_FILE}");
out("Тест-лимит:    " . ($TEST_LIMIT > 0 ? "{$TEST_LIMIT} статей" : "нет (весь файл)"));
out("-----------------------------------");

$outDir = dirname($OUTPUT_FILE);
if (!is_dir($outDir)) {
    mkdir($outDir, 0775, true);
}
$tmpOutput = $OUTPUT_FILE . '.tmp';
$outHandle = fopen($tmpOutput, 'wb');
if ($outHandle === false) {
    out("[ERROR] Не удалось создать выходной файл: {$tmpOutput}", 'err');
    finishPage();
    exit(1);
}

$reader = new XMLReader();
if (!$reader->open($INPUT_FILE, 'UTF-8', LIBXML_NONET | LIBXML_COMPACT)) {
    fclose($outHandle);
    @unlink($tmpOutput);
    out("[ERROR] Не удалось открыть XML-файл через XMLReader.", 'err');
    finishPage();
    exit(1);
}

$startTime = microtime(true);
$lastTick = 0.0;
$pagesScanned = 0;
$articlesKept = 0;
$approxBytesRead = 0;

$insidePage = false;
$skipPage = false;
$insideRevision = false;
$ns = -1;
$isRedirect = false;
$title = null;
$text = null;

while ($reader->read()) {
    if ($reader->nodeType === XMLReader::ELEMENT) {
        $name = $reader->localName;
        if ($name === 'page') {
            $insidePage = true;
            $skipPage = false;
            $insideRevision = false;
            $ns = -1;
            $isRedirect = false;
            $title = null;
            $text = null;
            $pagesScanned++;
            $approxBytesRead += 200;

            $now = microtime(true);
            if ($now - $lastTick >= 0.4) {
                $lastTick = $now;
                $elapsed = max(0.1, $now - $startTime);
                $pct = $totalInputBytes > 0 ? min(99.9, ($approxBytesRead / $totalInputBytes) * 100) : 0.0;
                $speed = formatBytes($approxBytesRead / $elapsed);
                out(sprintf(
                    "[%5.1f%%] Прочитано: ~%s / %s | Страниц: %d | Сохранено статей: %d | Скорость: %s/с",
                    $pct,
                    formatBytes(min($approxBytesRead, $totalInputBytes)),
                    formatBytes($totalInputBytes),
                    $pagesScanned,
                    $articlesKept,
                    $speed
                ));
            }
        } elseif ($insidePage && !$skipPage) {
            if ($name === 'revision') {
                $insideRevision = true;
            } elseif (!$insideRevision && $name === 'ns') {
                $ns = (int)trim($reader->readString());
                if ($ns !== 0) {
                    $skipPage = true;
                }
            } elseif (!$insideRevision && $name === 'redirect') {
                $isRedirect = true;
                $skipPage = true;
            } elseif (!$insideRevision && $name === 'title') {
                $title = $reader->readString();
                $approxBytesRead += strlen($title) + 32;
            } elseif ($insideRevision && $name === 'text') {
                $text = $reader->readString();
                $approxBytesRead += strlen($text) + 128;
            }
        }
    } elseif ($reader->nodeType === XMLReader::END_ELEMENT) {
        $name = $reader->localName;
        if ($name === 'revision') {
            $insideRevision = false;
        } elseif ($name === 'page' && $insidePage) {
            $insidePage = false;
            if (!$skipPage && $ns === 0 && !$isRedirect && $title !== null && $text !== null) {
                $cleaned = WikitextCleaner::cleanArticle($title, $text, $LANG_ID);
                if ($cleaned !== null) {
                    $jsonLine = json_encode(
                        ['ti' => $cleaned['title'], 'te' => $cleaned['text']],
                        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE
                    );
                    if ($jsonLine !== false) {
                        $jsonLine = str_replace(["\u{2028}", "\u{2029}"], ['\u2028', '\u2029'], $jsonLine);
                        fwrite($outHandle, $jsonLine . "\n");
                        $articlesKept++;
                        if ($TEST_LIMIT > 0 && $articlesKept >= $TEST_LIMIT) {
                            out("Достигнут тестовый лимит ({$TEST_LIMIT} статей), завершаем...", 'info');
                            break;
                        }
                    }
                }
            }
        }
    }
}

$reader->close();
fflush($outHandle);
fclose($outHandle);

if (file_exists($OUTPUT_FILE)) {
    @unlink($OUTPUT_FILE);
}
rename($tmpOutput, $OUTPUT_FILE);

$totalElapsed = microtime(true) - $startTime;
out("-----------------------------------");
out(sprintf(
    "[100.0%%] Готово за %.1f сек! Просканировано страниц: %d | Сохранено статей: %d | Размер: %s",
    $totalElapsed,
    $pagesScanned,
    $articlesKept,
    formatBytes((int)filesize($OUTPUT_FILE))
), 'ok');

finishPage();
