# Capitals and punctuation: which languages?

The module that writes capitals and punctuation over DiCoW's text (ADR 066)
uses a model that knows 47 languages. Its figures on DiCoW's own output cover
five of them (English, French, German, Spanish, Italian:
`dicow-readable-2026-12-22.md`, on the branch that brought the Mac's module).
This is a quicker look at the others, to say where it may write.

- **Data:** FLEURS, test part (CC-BY-4.0): the first 80 different sentences of
  each language, eight at a time as one voice without a pause, small letters
  and no marks. The words are the reference's: no recognition error.
- **Read:** F1 of the capitals, commas and periods, and the sentences closed
  where the reference goes on, for 1,000 words (« cut »). `readable.py`,
  ONNX Runtime 1.32.0, both sizes.

| Language | Words | `large`: capital / comma / period | Cut  | `small`: capital / comma / period | Cut  |
| -------- | ----- | --------------------------------- | ---- | --------------------------------- | ---- |
| af       | 1,819 | 85.2 / 61.2 / 89.6                | 8.2  | 74.9 / 45.1 / 74.4                | 21.4 |
| bg       | 1,690 | 89.7 / 85.0 / 85.4                | 9.5  | 81.2 / 82.5 / 76.7                | 19.5 |
| de       | 1,726 | 97.9 / 89.5 / 96.7                | 3.5  | 94.6 / 76.8 / 79.6                | 19.1 |
| en       | 1,737 | 86.0 / 75.0 / 86.2                | 11.5 | 78.6 / 64.9 / 72.5                | 23.6 |
| es       | 2,147 | 82.7 / 79.4 / 79.6                | 16.8 | 71.9 / 67.7 / 59.9                | 28.4 |
| et       | 1,299 | 91.0 / 91.4 / 92.1                | 4.6  | 85.3 / 86.7 / 83.0                | 16.2 |
| fi       | 1,303 | 90.7 / 87.7 / 91.9                | 7.7  | 84.3 / 81.8 / 83.5                | 17.7 |
| fr       | 2,054 | 82.8 / 77.3 / 79.2                | 16.6 | 71.7 / 67.0 / 62.7                | 29.2 |
| hr       | 1,558 | 89.2 / 68.1 / 87.6                | 7.7  | 79.7 / 64.2 / 72.2                | 26.3 |
| hu       | 1,421 | 83.4 / 82.7 / 84.2                | 7.0  | 75.5 / 79.2 / 66.4                | 28.9 |
| id       | 1,543 | 83.1 / 75.6 / 89.6                | 6.5  | 72.3 / 56.4 / 70.6                | 20.1 |
| it       | 1,930 | 84.5 / 77.3 / 83.8                | 12.4 | 70.3 / 60.4 / 67.3                | 27.5 |
| kk       | 1,338 | 92.5 / 69.6 / 92.2                | 4.5  | 82.6 / 59.5 / 83.2                | 12.7 |
| ky       | 1,306 | 89.4 / 81.5 / 91.8                | 6.1  | 78.8 / 70.8 / 81.6                | 16.1 |
| lt       | 1,468 | 88.6 / 81.5 / 86.2                | 11.6 | 77.3 / 75.9 / 69.6                | 29.3 |
| lv       | 1,433 | 89.9 / 93.2 / 90.6                | 3.5  | 82.6 / 83.6 / 80.2                | 16.7 |
| mk       | 1,670 | 87.9 / 77.9 / 88.0                | 8.4  | 79.8 / 67.0 / 73.4                | 22.8 |
| nl       | 1,875 | 88.2 / 76.1 / 87.6                | 8.5  | 81.5 / 65.0 / 76.2                | 19.2 |
| pl       | 1,456 | 86.6 / 89.5 / 89.4                | 7.6  | 79.0 / 79.6 / 76.1                | 22.7 |
| pt       | 1,903 | 83.0 / 76.8 / 85.3                | 11.0 | 74.8 / 65.3 / 67.3                | 23.1 |
| ro       | 1,877 | 85.9 / 71.6 / 82.8                | 13.3 | 75.0 / 61.1 / 64.8                | 28.2 |
| ru       | 1,599 | 88.4 / 89.6 / 88.5                | 6.9  | 74.9 / 80.4 / 72.8                | 26.3 |
| so       | 1,911 | 72.3 / 35.4 / 68.5                | 25.1 | 63.2 / 30.4 / 57.0                | 34.5 |
| sr       | 1,576 | 88.2 / 82.3 / 93.4                | 7.0  | 75.5 / 67.8 / 76.2                | 22.8 |
| sw       | 1,670 | 76.5 / 52.8 / 79.4                | 15.6 | 69.1 / 40.0 / 64.1                | 27.5 |
| uk       | 1,498 | 84.5 / 85.1 / 87.3                | 9.3  | 78.7 / 80.3 / 77.4                | 22.0 |

**Kept,** 23 languages: those where `large` does about as well as, or better than, in the five
already measured (its worst there: Spanish and French, some 17 cuts). **Left as
DiCoW writes them:** Afrikaans, Somali and Swahili (commas under 65); Turkish,
whose « ı » and « i » have capitals the model's rules get wrong; Icelandic (too
few sentences to say); Greek, whose question mark is « ; »; and the languages
written with other marks (Arabic, Chinese, Hindi, Japanese, Korean…), or that
the model does not know. FLEURS is read speech: a conversation was measured in
English only.
