# Third-Party Software & Model Notices

DashPredy incorporates and builds upon the following open-source quantitative research frameworks, pre-trained foundation models, and architectural patterns. Open-source licenses apply strictly to the referenced code and model weights; all upstream trademarks remain the property of their respective owners, and DashPredy does not claim official endorsement or partnership.

---

## 1. Microsoft Qlib (MIT License)
- **DashPredy Component:** *DashPredy Alpha158 Quant (Built on Microsoft Qlib)*
- **Repository:** https://github.com/microsoft/qlib
- **Attribution:** Uses causal adaptation of Qlib's Alpha158 price/volume factor definitions and DoubleEnsemble gradient-boosted modeling.
- **License:** MIT License (Copyright (c) Microsoft Corporation). Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files to deal in the Software without restriction, including the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, subject to inclusion of copyright and permission notices.

## 2. Kronos Financial Candlestick Foundation Model (MIT License)
- **DashPredy Component:** *DashPredy K-Line Forecaster (Powered by Kronos)*
- **Repository & Weights:** https://github.com/shiyu-coder/Kronos · https://huggingface.co/NeoQuasar/Kronos-mini
- **Attribution:** Pinned open-weight K-line (OHLCV) foundation model reference & hierarchical candlestick tokenization forecaster.
- **License:** MIT License / Open Research Weights.

## 3. TradingAgents (Apache License 2.0)
- **DashPredy Component:** *DashPredy AI Trading Desk (Powered by TradingAgents)*
- **Repository:** https://github.com/TauricResearch/TradingAgents
- **Attribution:** Multi-agent LLM firm committee architecture separating Technical Analysis, Macro Sentiment, Bull vs. Bear Adversarial Debate, and Risk Management review.
- **License:** Apache License, Version 2.0.

## 4. AI4Finance Foundation — FinRL, FinGPT & FinRobot (MIT / Apache-2.0)
- **DashPredy Components:**
  - *DashPredy Policy Sizer (Built on FinRL)* — https://github.com/AI4Finance-Foundation/FinRL (**MIT License**)
  - *DashPredy Macro Sentiment AI (Powered by FinGPT / FinRobot)* — https://github.com/AI4Finance-Foundation/FinGPT & https://github.com/AI4Finance-Foundation/FinRobot (**MIT / Apache-2.0**)

## 5. QuantConnect LEAN & Hummingbot (Apache License 2.0)
- **DashPredy Component:** *DashPredy Microstructure Shield (Orderbook & Liquidity Engine)*
- **Repositories:** https://github.com/QuantConnect/Lean · https://github.com/hummingbot/hummingbot
- **License:** Apache License, Version 2.0.

## 6. Jesse (MIT License Core)
- **DashPredy Component:** *DashPredy Sniper Technicals (Optuna-Calibrated Core)*
- **Repository:** https://github.com/jesse-ai/jesse
- **License:** MIT License (open-source core strategy evaluation & calibration concepts; no commercial Jesse live plugin code included).

## 7. Clean-Room Mathematical Implementations (Zero Copyleft Code)
- **Adaptive Regime Guard (Dissimilarity Index Outlier Engine):** Clean-room mathematical implementation of standardized feature-centroid Dissimilarity Index (`DI`) and rolling regime boundary calibration inspired by open academic literature on adaptive trading systems. Zero GPL-3.0 (`Freqtrade`) source code is copied or linked.
- **Event-Driven Microstructure Gates:** Clean-room TypeScript implementation of bid/ask skew, liquidity vacuum, and spread-to-SL guards. Zero LGPL-3.0 (`NautilusTrader`) source code is copied or linked.
