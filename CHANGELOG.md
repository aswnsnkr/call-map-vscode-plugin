# Changelog

## 0.3.0
- Files with the same name in different folders are told apart: labels show the folder when needed, and colours and file groups are kept per path.
- Group by file is now a menu with a file picker: show or hide each file, with Select all and Unselect all.
- Sponsor link on the extension page.
- New README with a feature overview, quick start, screenshots and a sample project for trying the graph.

## 0.2.0
- Backtracking: show who calls a function (↑ badge on every card, Show Callers Map command). Smaller package. Publishing via Marketplace Trusted Publishing.
- Branch labels: full conditions instead of cut-off text; stacked (`case 1 / case 2`) and fall-through case labels; calls inside `#if`/`#ifdef`/`#elif`/`#else` arms show their preprocessor condition, and only one arm is used for structure; correct labels for nested braceless if/else (dangling else) inside if/for/while; `else` after an empty `if (a);`.
- Tested against real OSPI, flash, MCAN and SPI driver code (over 3,000 call sites).

## 0.1.0
- First release: interactive, branch-aware call map. Click to expand callees, cross-file resolution via the language's call hierarchy provider, if/else/switch/loop conditions on hover, file grouping, auto layout direction, PNG export, liquid-glass UI.
