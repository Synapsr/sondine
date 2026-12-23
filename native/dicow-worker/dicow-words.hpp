// The user's words while DiCoW transcribes (bench/results/dicow-names-2026-12-23.md).
// A study, behind `--words`: without that option, or with a request that
// carries no `words`, the worker's output is today's, byte for byte.
//
//   prompt    the words after <|startofprev|>, on every window, nothing else carried
//   sentence  the same, as one sentence without punctuation
//   boost     a tree of the words' tokens; the tokens that continue a word get +λ
//   check     decoded as today; words that sound like one of the list are decoded
//             again in both spellings on the same encoder output, replaced when the
//             list's is more probable by τ nats
//
// Included by sondine-dicow-worker.cpp only (C++17, no other file to build).
#pragma once

#include "whisper.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <map>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace dicow_words {

// ---------------------------------------------------------------------------
// Text: lower case, folding, phonetic-fr/2 (packages/core/src/text/phonetic.ts)
// ---------------------------------------------------------------------------

/** U+00C0..U+017F without its marks, lower case; '?' for what is not a Latin letter. */
const char FOLD_LATIN[] =
    "aaaaaa?ceeeeiiii?nooooo??uuuuy??aaaaaa?ceeeeiiii?nooooo??uuuuy?yaaaaaaccccccccdd??eeeeeeeeeegggggggghh??iiiiiiiii?"
    "??jjkk?llllll????nnnnnn???oooooo??rrrrrrsssssssstttt??uuuuuuuuuuuuwwyyyzzzzzz?";

/** One code point from UTF-8 at `s[i]`; advances `i`. */
inline uint32_t next_code_point(const std::string & s, size_t & i) {
    unsigned char c = static_cast<unsigned char>(s[i]);
    if (c < 0x80) {
        i++;
        return c;
    }
    int      n  = c >= 0xF0 ? 3 : c >= 0xE0 ? 2 : c >= 0xC0 ? 1 : 0;
    uint32_t cp = c & (0x3F >> n);
    i++;
    for (int k = 0; k < n && i < s.size(); k++, i++) cp = (cp << 6) | (static_cast<unsigned char>(s[i]) & 0x3F);
    return cp;
}

inline void put_code_point(std::string & out, uint32_t cp) {
    if (cp < 0x80) {
        out.push_back(static_cast<char>(cp));
    } else if (cp < 0x800) {
        out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
        out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else {
        out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
}

inline uint32_t lower_code_point(uint32_t cp) {
    if (cp >= 'A' && cp <= 'Z') return cp + 32;
    if (cp >= 0xC0 && cp <= 0xDE && cp != 0xD7) return cp + 32;
    if (cp == 0x178) return 0xFF;
    if (cp >= 0x100 && cp <= 0x17F && cp != 0x130 && cp != 0x131 && cp != 0x138 && cp != 0x149 && cp != 0x17F) {
        const bool odd_upper = (cp >= 0x139 && cp <= 0x148) || (cp >= 0x179 && cp <= 0x17E);
        if (odd_upper ? (cp % 2 == 1) : (cp % 2 == 0)) return cp + 1;
    }
    return cp;
}

/** Lower case, as DiCoW writes (it was trained on texts without capitals). */
inline std::string lower(const std::string & s) {
    std::string out;
    for (size_t i = 0; i < s.size();) put_code_point(out, lower_code_point(next_code_point(s, i)));
    return out;
}

/** Latin letters only, lower case, without marks; empty when the word holds anything else (but ' and -). */
inline std::string letters_of(const std::string & word) {
    std::string out;
    for (size_t i = 0; i < word.size();) {
        uint32_t cp = lower_code_point(next_code_point(word, i));
        if (cp >= 'a' && cp <= 'z') out.push_back(static_cast<char>(cp));
        else if (cp >= 0xC0 && cp <= 0x17F && FOLD_LATIN[cp - 0xC0] != '?') out.push_back(FOLD_LATIN[cp - 0xC0]);
        else if (cp == '\'' || cp == 0x2019 || cp == '-') continue;
        else return {};
    }
    return out;
}

inline bool vowel(char c) { return c == 'a' || c == 'e' || c == 'i' || c == 'o' || c == 'u' || c == 'y'; }

/** phonetic-fr/2's key of lower-case ASCII letters (three or more), as phonetic.ts gives it. */
inline std::string phonetic_key(const std::string & word) {
    if (word.size() < 3) return word;
    for (char c : word)
        if (c < 'a' || c > 'z') return word;
    std::string s = word;
    // Each rule rewrites the whole word left to right, its lookarounds reading the word before it.
    auto pass = [&](auto && rule) {
        std::string out;
        size_t      i = 0;
        while (i < s.size()) {
            size_t used = rule(i, out);
            if (used == 0) out.push_back(s[i++]);
            else i += used;
        }
        s = out;
    };
    auto at   = [&](size_t i) { return i < s.size() ? s[i] : '\0'; };
    auto is   = [&](size_t i, const char * lit) { return s.compare(i, strlen(lit), lit) == 0; };
    auto lit  = [&](const char * from, const char * to) {
        pass([&](size_t i, std::string & out) -> size_t {
            if (!is(i, from)) return 0;
            out += to;
            return strlen(from);
        });
    };
    auto soft = [&](char c) { return c == 'e' || c == 'i' || c == 'y'; };
    // Nasal: followed by a consonant other than n, m, or by the end.
    auto nasal_end = [&](size_t j) { return j >= s.size() || (!vowel(s[j]) && s[j] != 'n' && s[j] != 'm'); };

    if (s[0] == 'h') s.erase(0, 1);
    pass([&](size_t i, std::string & out) -> size_t {
        if (is(i, "ch") && (at(i + 2) == 'r' || at(i + 2) == 'l')) return out += "k", 2;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if (is(i, "sch")) return out += "X", 3;
        if (is(i, "sh") || is(i, "ch")) return out += "X", 2;
        return 0;
    });
    lit("ph", "f");
    lit("th", "t");
    lit("gh", "g");
    lit("rh", "r");
    lit("w", "v");
    pass([&](size_t i, std::string & out) -> size_t {
        if (is(i, "qu")) return out += "k", 2;
        if (is(i, "q")) return out += "k", 1;
        if (is(i, "ck")) return out += "k", 2;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if (is(i, "cc") && soft(at(i + 2))) return out += "ks", 2;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if (s[i] == 'c' && soft(at(i + 1))) return out += "s", 1;
        return 0;
    });
    lit("c", "k");
    pass([&](size_t i, std::string & out) -> size_t {
        if (is(i, "gu") && soft(at(i + 2))) return out += "G", 2;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if (s[i] == 'g' && soft(at(i + 1))) return out += "j", 1;
        return 0;
    });
    lit("gn", "ni");
    pass([&](size_t i, std::string & out) -> size_t {
        if (i > 0 && vowel(s[i - 1]) && is(i, "ill")) return out += "iy", 3;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if (is(i, "eau")) return out += "o", 3;
        if (is(i, "au")) return out += "o", 2;
        return 0;
    });
    lit("oi", "va");
    lit("ou", "u");
    pass([&](size_t i, std::string & out) -> size_t {
        if ((s[i] == 'a' || s[i] == 'e') && at(i + 1) == 'i' && (at(i + 2) == 'n' || at(i + 2) == 'm') && nasal_end(i + 3))
            return out += "in", 3;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if (is(i, "ai") || is(i, "ei")) return out += "e", 2;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if ((s[i] == 'a' || s[i] == 'e') && (at(i + 1) == 'n' || at(i + 1) == 'm') && nasal_end(i + 2)) return out += "an", 2;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if (s[i] == 'o' && (at(i + 1) == 'n' || at(i + 1) == 'm') && nasal_end(i + 2)) return out += "on", 2;
        return 0;
    });
    pass([&](size_t i, std::string & out) -> size_t {
        if ((s[i] == 'i' || s[i] == 'u' || s[i] == 'y') && (at(i + 1) == 'n' || at(i + 1) == 'm') && nasal_end(i + 2))
            return out += "in", 2;
        return 0;
    });
    // Endings that are not heard.
    {
        size_t n    = s.size();
        char   last = n > 0 ? s[n - 1] : '\0';
        if (last == 't' || last == 'd' || last == 's' || last == 'z') {
            if (n >= 4 && s[n - 2] == 'e') s.erase(n - 2);
            else if (n >= 3) s.erase(n - 1);
        }
    }
    if (s.size() >= 4 && (s.compare(s.size() - 2, 2, "er") == 0 || s.compare(s.size() - 2, 2, "ez") == 0)) {
        s.erase(s.size() - 1);
    }
    if (s.size() >= 3 && s.back() == 'e') s.pop_back();
    lit("x", "ks");
    lit("z", "s");
    lit("h", "");
    lit("y", "i");
    lit("G", "g");
    std::string key;
    for (char c : s)
        if (key.empty() || key.back() != c) key.push_back(c);
    return key.empty() ? word : key;
}

/** The key of a word as written, or of words run together; empty outside Latin letters or under three. */
inline std::string key_of(const std::string & text) {
    std::string letters = letters_of(text);
    if (letters.size() < 3) return {};
    return phonetic_key(letters);
}

inline int edit_distance(const std::string & a, const std::string & b) {
    std::vector<int> row(b.size() + 1);
    for (size_t j = 0; j <= b.size(); j++) row[j] = static_cast<int>(j);
    for (size_t i = 1; i <= a.size(); i++) {
        int diag = row[0];
        row[0]   = static_cast<int>(i);
        for (size_t j = 1; j <= b.size(); j++) {
            int up = row[j];
            row[j] = std::min({ row[j] + 1, row[j - 1] + 1, diag + (a[i - 1] == b[j - 1] ? 0 : 1) });
            diag   = up;
        }
    }
    return row[b.size()];
}

/** Whether `heard` (a key) sounds like `word` (a key): the same, or one edit on five sounds or more, same first. */
inline bool sounds_like(const std::string & heard, const std::string & word) {
    if (heard.empty() || word.empty()) return false;
    if (heard == word) return true;
    return heard.size() >= 5 && word.size() >= 5 && heard[0] == word[0] && edit_distance(heard, word) == 1;
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

enum class Method { none, prompt, sentence, boost, check };

struct Options {
    Method method = Method::none;
    /** boost: λ, the bonus of a token that continues a word; check: τ, in nats. */
    float  strength = 3.0f;
    /** boost: λ₀, the bonus of a word's first token. */
    float  first = 0.0f;
};

struct Node {
    std::unordered_map<whisper_token, int> next;
    bool                                   word = false;
};

struct List {
    std::vector<std::string> words;  // as the user wrote them, once each without case
    std::vector<std::string> lowers; // their lower case
    std::vector<std::string> keys;   // their phonetic keys (empty outside Latin letters)
    std::vector<Node>        tree;   // tree[0] is the root
    std::atomic<int>         boosted{ 0 };
    std::atomic<int>         broken{ 0 };
    std::atomic<int>         flips{ 0 };
    /** boost: per stream, where in the window the bonus changed the token chosen. */
    std::mutex                                          mutex;
    std::unordered_map<const void *, std::vector<int>> flipped;

    bool empty() const { return words.empty(); }
};

inline std::vector<whisper_token> tokens_of(whisper_context * ctx, const std::string & text) {
    std::vector<whisper_token> tokens(text.size() + 8);
    int                        n = whisper_tokenize(ctx, text.c_str(), tokens.data(), static_cast<int>(tokens.size()));
    if (n < 0) {
        tokens.resize(static_cast<size_t>(-n));
        n = whisper_tokenize(ctx, text.c_str(), tokens.data(), static_cast<int>(tokens.size()));
    }
    tokens.resize(static_cast<size_t>(std::max(n, 0)));
    return tokens;
}

/** The request's words, lower-cased and kept once, with their keys and tree. */
/** The word with its first letter in capital (ASCII and Latin-1 and Extended-A). */
inline std::string capitalized(const std::string & word) {
    if (word.empty()) return word;
    size_t   i  = 0;
    uint32_t cp = next_code_point(word, i);
    uint32_t up = cp;
    if (cp >= 'a' && cp <= 'z') up = cp - 32;
    else if (cp >= 0xE0 && cp <= 0xFE && cp != 0xF7) up = cp - 32;
    else if (cp >= 0x100 && cp <= 0x17F && lower_code_point(cp - 1) == cp) up = cp - 1;
    std::string out;
    put_code_point(out, up);
    return out + word.substr(i);
}

inline bool starts_upper(const std::string & word) {
    size_t i = 0;
    if (word.empty()) return false;
    uint32_t cp = next_code_point(word, i);
    return lower_code_point(cp) != cp;
}

inline void build(whisper_context * ctx, const std::vector<std::string> & given, List & list) {
    list.words.clear();
    list.lowers.clear();
    list.keys.clear();
    list.tree.assign(1, Node{});
    for (const auto & word : given) {
        std::string low = lower(word);
        if (low.empty() || std::find(list.lowers.begin(), list.lowers.end(), low) != list.lowers.end()) continue;
        list.words.push_back(word);
        list.lowers.push_back(low);
        list.keys.push_back(key_of(low));
        // The engine writes a name with a capital or without (DiCoW's texts often have none).
        std::vector<std::string> forms;
        for (const std::string & w : { word, low, capitalized(low) })
            if (std::find(forms.begin(), forms.end(), w) == forms.end()) forms.push_back(w);
        std::vector<std::string> spelled;
        for (const auto & w : forms) {
            spelled.push_back(" " + w);
            spelled.push_back(w);
        }
        for (const std::string & form : spelled) {
            int node = 0;
            for (whisper_token t : tokens_of(ctx, form)) {
                auto it = list.tree[static_cast<size_t>(node)].next.find(t);
                if (it == list.tree[static_cast<size_t>(node)].next.end()) {
                    list.tree.push_back(Node{});
                    int child                                       = static_cast<int>(list.tree.size()) - 1;
                    list.tree[static_cast<size_t>(node)].next[t] = child;
                    node                                           = child;
                } else {
                    node = it->second;
                }
            }
            list.tree[static_cast<size_t>(node)].word = true;
        }
    }
}

/** A: the prompt's text. */
inline std::string prompt_text(const List & list, Method method) {
    std::string text;
    if (method == Method::sentence) {
        text = "on parle ici de";
        for (size_t k = 0; k < list.words.size(); k++) {
            text += k + 1 == list.words.size() && k > 0 ? " et " : " ";
            text += list.words[k];
        }
        return text;
    }
    for (size_t k = 0; k < list.words.size(); k++) text += (k > 0 ? " " : "") + list.words[k];
    return text;
}

// ---------------------------------------------------------------------------
// B: the bonus while decoding (greedy: never taken back, broken words counted)
// ---------------------------------------------------------------------------

struct Boost {
    List *  list;  // the counters change, the words do not
    Options options;
};

/** The tree node the current word reaches, -1 off the tree; `start` true when the next token begins a word. */
inline int current_node(whisper_context * ctx, const List & list, const whisper_token_data * tokens, int n, bool * at_start,
                        int * word_start = nullptr) {
    const whisper_token eot = whisper_token_eot(ctx);
    *at_start               = n == 0 || tokens[n - 1].id >= eot;
    if (word_start != nullptr) *word_start = n;
    if (*at_start) return 0;
    int k = n - 1;
    while (k > 0 && tokens[k].id < eot) {
        const char * text = whisper_token_to_str(ctx, tokens[k].id);
        if (text != nullptr && text[0] == ' ') break;
        k--;
    }
    if (tokens[k].id >= eot) k++;
    if (word_start != nullptr) *word_start = k;
    int node = 0;
    for (int j = k; j < n; j++) {
        auto it = list.tree[static_cast<size_t>(node)].next.find(tokens[j].id);
        if (it == list.tree[static_cast<size_t>(node)].next.end()) return -1;
        node = it->second;
    }
    return node;
}

inline void boost_logits(whisper_context * ctx, const void * stream, const whisper_token_data * tokens, int n, float * logits,
                         const Boost & b) {
    List &       list = *b.list;
    std::vector<int> flips;
    {
        std::lock_guard<std::mutex> guard(list.mutex);
        auto &                      at = list.flipped[stream];
        if (n == 0) at.clear();
        flips = at;
    }
    bool         start = false;
    int          node  = current_node(ctx, list, tokens, n, &start);
    if (n > 0) {
        // The word was inside the tree, unfinished, and the last token ended it or left the tree.
        bool before_start = false;
        int  word_start   = 0;
        int  before       = current_node(ctx, list, tokens, n - 1, &before_start, &word_start);
        if (before > 0 && !list.tree[static_cast<size_t>(before)].word) {
            bool left = start || node < 0;
            if (!left) {
                const char * text = whisper_token_to_str(ctx, tokens[n - 1].id);
                left              = text != nullptr && text[0] == ' ';
            }
            // Broken by the bonus: it chose one of the word's tokens.
            if (left && std::any_of(flips.begin(), flips.end(), [&](int f) { return f >= word_start && f <= n - 2; }))
                list.broken++;
        }
    }
    const int n_vocab = whisper_n_vocab(ctx);
    const int top     = static_cast<int>(std::max_element(logits, logits + n_vocab) - logits);
    if (node > 0) {
        for (const auto & [token, child] : list.tree[static_cast<size_t>(node)].next) {
            (void) child;
            logits[token] += b.options.strength;
        }
        list.boosted++;
    }
    if (b.options.first != 0.0f) {
        // A word of the list may start here: after a space-led token, or at the segment's start.
        for (const auto & [token, child] : list.tree[0].next) {
            (void) child;
            const char * text = whisper_token_to_str(ctx, token);
            if (start || (text != nullptr && text[0] == ' ')) logits[token] += b.options.first;
        }
    }
    if (static_cast<int>(std::max_element(logits, logits + n_vocab) - logits) != top) {
        list.flips++;
        std::lock_guard<std::mutex> guard(list.mutex);
        list.flipped[stream].push_back(n);
    }
}

// ---------------------------------------------------------------------------
// C: a second opinion on the same sound
// ---------------------------------------------------------------------------

/** A window of one voice: its offset and the tokens its decoder kept (whisper_state_window_*). */
struct Window {
    int                        voice = 0;
    int                        seek  = 0;  // mel frames (10 ms)
    std::vector<whisper_token> tokens;
    /** Its segments: their tokens [from, to) in `tokens`, and their index among the request's (-1: no text). */
    struct Part {
        int from, to, segment;
    };
    std::vector<Part> segments;
};

struct Candidate {
    int         window;
    int         from, to;  // tokens [from, to) of the window: whole words
    int         word;      // in the list
    std::string heard;     // the words as decoded
    double      start = 0, end = 0;
    float       delta  = 0;  // log P(list's) − log P(heard's), in nats
    bool        agree  = false;  // the prefix's greedy choice is the heard first token
    bool        replaced = false;
};

/** log-softmax of `logits` at `token`, over the tokens greedy decoding may choose. */
inline float log_prob(const float * logits, int n_vocab, whisper_token token, const std::vector<bool> & banned) {
    float max = -std::numeric_limits<float>::infinity();
    for (int i = 0; i < n_vocab; i++)
        if (!banned[static_cast<size_t>(i)]) max = std::max(max, logits[i]);
    double sum = 0;
    for (int i = 0; i < n_vocab; i++)
        if (!banned[static_cast<size_t>(i)]) sum += std::exp(static_cast<double>(logits[i] - max));
    return logits[token] - max - static_cast<float>(std::log(sum));
}

/** Sum of log P over `tail` after the context's `n_past` tokens, on the context's own state. */
inline bool score_tail(whisper_context * ctx, int n_past, const std::vector<whisper_token> & tail,
                       const float * first_logits, int n_vocab, const std::vector<bool> & banned, int threads,
                       double * total) {
    *total = log_prob(first_logits, n_vocab, tail[0], banned);
    for (size_t k = 0; k + 1 < tail.size(); k++) {
        if (whisper_decode(ctx, &tail[k], 1, n_past + static_cast<int>(k), threads) != 0) return false;
        *total += log_prob(whisper_get_logits(ctx), n_vocab, tail[k + 1], banned);
    }
    return true;
}

}  // namespace dicow_words
