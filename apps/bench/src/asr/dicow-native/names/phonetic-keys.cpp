#include "dicow-words.hpp"
#include <iostream>
int main() { std::string w; while (std::getline(std::cin, w)) if (!w.empty()) std::cout << w << '\t' << dicow_words::phonetic_key(w) << '\n'; }
