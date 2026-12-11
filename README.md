# Exelix AI v2: setup guide

Exelix AI v2 trades Binance USDⓈ-M Futures **only the way you tell it to**. It acts on two things: orders you type in the chat and confirm, and rules you describe and switch on. Before any order goes out, Exelix checks it against your limits.

---

## 1. Install

### Windows
1. Unzip `Exelix-AI-v2-Windows.zip` anywhere, for example `C:\Exelix`.
2. Run `Exelix AI.exe`. The app isn't signed, so Windows may show "Windows protected your PC". Click **More info → Run anyway**.
3. The first time you use screen reading, Exelix downloads the English text-recognition data (a few MB). After that, reading works offline.

### Android
The Android app comes as a project that you build once in Android Studio:
1. Install Android Studio (free).
2. Unzip `Exelix-AI-v2-source.zip` and open its `android` folder in Android Studio. Keep the `shared` folder next to it, because the build copies the app's screens from there.
3. Let it finish syncing, then **Build → Build App Bundle(s)/APK(s) → Build APK(s)**. The APK is saved in `android/app/build/outputs/apk/`.
4. Copy the APK to your phone and install it. You need to allow installs from that source.
5. On Android 13 and newer, open **Settings → Apps → Exelix AI → ⋮ (top right) → Allow restricted settings**. Without this, Android won't let you turn on the next switch.
6. Open Exelix → **☰ More** → **Screen** → **Open settings**, and turn on **Exelix AI screen control**. This is what lets Exelix read the Binance app and tap its buttons. It only watches the Binance app (`com.binance.dev`).

---

## 2. First start
1. **Set your password.** It locks the app and encrypts your API keys. Exelix locks itself after 15 minutes of no use; you can change that time in Settings. The bot keeps running while the app is locked.
2. **Settings → Binance API.** Create a key in Binance → API Management, tick **Enable Futures**, and **never** tick withdrawals. Restrict the key to your IP address if you can. Paste the key and secret, then press **Save keys**.
3. **Settings → Limits.** Changing these needs your password:
   - Max margin per order (default 20 USDT), max position value (400 USDT), max leverage (20x)
   - Max open positions (2), max loss per day (30 USDT), max orders per day (20)
   - Always use a stop loss (on)
   - Rules must pass the 77% rule plus the second check before they can trade real money (on)
   - Ask me before chat orders (on)
4. **Choose the trading mode** (top bar). Switching to a real-money mode needs your password.

| Mode | How orders are placed | Notes |
|---|---|---|
| **Live: Binance API** (recommended) | Directly through Binance's official Futures API | The fastest and most exact mode. Your stop loss and take profit are placed **on Binance**, so they still work when Exelix is closed. |
| **Live: screen taps/clicks** | Exelix taps or clicks the real Buy/Long, Sell/Short and Close buttons in the Binance app or website | You teach it the buttons first (section 4). Exelix enforces the stop loss and take profit itself, so they only work **while Exelix is running**. |
| Binance demo account | API, on Binance's demo (test money) server | Needs a separate demo key. |
| Paper | Simulated | Fake money, for trying out rules. |

---

## 3. Talking to Exelix (Chat tab)
| You type | Exelix does |
|---|---|
| `long btc 10x $20 tp 2% sl 1%` | Shows you the order and waits for **Yes**, then places it |
| `short eth 5x 15 usdt tp 20% roe` | Treats a ROE target as a price move (20% ÷ 5x = 4%) |
| `long sol limit 150 3x $10` | Places a limit order |
| `close btc` · `close 50% btc` · `close all` | Closes at market |
| `when rsi below 30 on 5m long btc 10x $10 tp 1.5% sl 0.8%` | Creates a **rule**, backtests it on 3,000 candles, and asks you to switch it on |
| `if ema 9 crosses above ema 21 on 15m long eth 5x $20 tp 2% sl 1% exit when rsi above 75` | A rule with its own exit condition |
| `when buy flow above 65% and book above 1.5 long btc 10x $10 ask me` | A rule that uses live trades and the order book, and asks you before each trade |
| `rules` · `enable rule r1ab2c` · `disable rule …` · `delete rule …` | Manage your rules |
| `backtest rule …` · `improve rule …` · `adopt 1` | Test a rule, or search for a better version of it |
| `status` · `pause` · `resume` | Positions and PnL; stop or start the bot |
| `set max order 25` · `set max leverage 10` · `set max daily loss 50` | Change a limit (password needed) |
| `watch eth 5m` · `how is the market going?` · `what is liquidation?` · `calc` | Chart, a quick read of the market, futures notes, the calculator |

Conditions Exelix understands: price above/below a level · price crosses or sits above/below an EMA · EMA crosses EMA · RSI above/below · N green/red candles · volume spike · price up/down X% · taker buy/sell flow % · order-book bid/ask ratio.

**Optional AI assistant.** If you add a Claude API key in Settings, the chat also understands instructions written however you like. Exelix turns them into the same kind of order or rule, and they still need your **Yes** and still go through your limits.

### "Improve": making a working rule better
After every 5 closed trades from a rule, Exelix offers to improve it. `improve rule …` tests nearby versions of **your** rule: different take-profit and stop-loss distances, EMA lengths and RSI levels. It never changes the coin, the side, the amount or the leverage. A suggested version must:
1. win **77%** or more of at least 10 backtested trades, and
2. pass the **second check**: on the most recent 30% of the data, which the search never sees, it must again win 77%+, make a net profit after fees, and have a profit factor of at least 1.2.

You pick a version with `adopt 1` (or 2, 3). Exelix keeps the old version in the rule's history.

---

## 3b. The Scalper (your 1-minute strategy)
Open the **⚡ Scalper** tab (bottom bar) and press **Scalper on**, or type `scalper on`. It works in every mode, including **Live: Binance API**.
- **Coin:** every 3 minutes it scans the 25 most traded USDT coins. It picks the one whose 1m chart has turned most reliably after long runs and moves enough to pay the targets. Click a coin to trade only that one (`scalper coin eden`); `scalper auto` lets it pick again.
- **Entry:** after **3 or more** closed 1m candles of one colour, it waits for the current candle to turn and for at least 55–60% of the last 30 seconds of trades to agree. Then it opens the opposite way (after greens it sells, after reds it buys). It only enters in the first 45 seconds of a candle, and holds one Scalper trade at a time.
- **Trade types** (all profits are **after fees**):
  - **Main** (most trades, 60%+ of flow agrees): past **+2 USDT** it keeps going while the flow still agrees and closes once it gives back a quarter of its best. Otherwise it closes at +2, or at **+1 USDT** near the end of the minute. If it isn't there by the next candle, it closes at **+0.75**, and after that at no less than **+0.10**.
  - **Safe** (55–60% of flow agrees): closes at **+0.75**, or at **+0.10** after 3 candles.
  - **Maximum effort** (8+ candle run, 65%+ flow, order book on its side, at most 2 a day): runs by itself, lets the profit grow, and closes once it gives back 30% of its best profit. It never goes below +0.10.
  - It **never closes at a loss**. The only losing exit is the stop loss.
- **Cross margin:** the Scalper uses cross margin, so your whole futures balance backs the trade and liquidation is far away.
- **Stop loss on every order:** 25% of the way from entry to liquidation. On cross margin that's a loss of about 25% of your balance (about -2.5 USDT at 10 USDT). In API mode the stop sits on Binance itself.
- **Averaging down (once per trade, longs and shorts):** when the loss reaches about 80% of the way to the stop (about -2 USDT at a 10 USDT balance), it adds more so the average entry gets closer to the price. Total margin can go up to **75% of your futures balance**. The stop then moves 25% of the way to the new liquidation price, so the worst loss stays at about 25% of the balance. After an add it only closes at **+0.75 or more** (Main targets still apply). The stop sits very close after a full add, so it can be hit soon after.
- **Patterns:** if a 1m pattern from the pattern library points strongly the other way (60%+ in the latest year), it skips that entry.
- **Size:** 20x leverage. Margin depends on your balance: under 15 USDT → **2**, 15+ → **3**, 25+ → **4**, 30+ → **5** USDT. In screen mode Exelix can't read your balance, so type it with `scalper balance 15`.
- **Losses:** when the day is negative, it takes only strong (Main or Maximum) signals until the day is back above zero. After 3 stop-outs in a day it pauses until tomorrow. Your daily loss limit in Settings applies too.
- **What to expect:** at 2–3 USDT margin, a +1 USDT net profit needs a move of roughly 1.7–2.6% inside a minute. That's common on fast coins like EDEN but rare on BTC or ETH, which is why the scanner prefers fast coins. On slow charts, most trades will end at +0.10 to +0.75.

## 3c. Patterns (☰ More → Patterns, and the 📊 Market tab)
Exelix studies 5 years of Binance futures candles on 1m, 5m and 15m. It turns every candle into a short code: its colour, body size compared to the coin's normal candle, long top/bottom wicks, and whether buyers or sellers drove it on high volume. Then it groups look-alike 3-candle and 5-candle sequences and records what the price did over the next 3 candles. It keeps only patterns that leaned the same way in the older years **and** in the most recent year, which they weren't learned from.
- **☰ More → Patterns** shows the library as folders: 1m, 5m and 15m, each with 3-candle details and 5-candle shapes. Each pattern shows its win rate, number of cases and the best UTC hours.
- **📊 Market** shows patterns that just completed or are forming right now on the coin you're viewing.
- The library is built with `tools/patterns/mine.mjs` (needs internet access to data.binance.vision and fapi.binance.com) and ships inside the app.

## 4. Teaching the Binance buttons (☰ More → Screen)
This is only needed for **Live: screen taps/clicks**.
1. Choose **Binance app** or **Binance website / desktop**. Each keeps its own button map.
2. Set **Amount box shows** to the unit your Binance order form uses: USDT cost (margin), USDT order value, or coin.
3. For each button, use one of these:
   - **Teach.** On Android, Exelix opens Binance and you tap the button there once. Leave the amount box empty when you teach Buy/Long and Sell/Short, so the tap can't place an order. On Windows, hold the mouse over the button; Exelix hides itself and records the spot after 4 seconds.
   - **Capture Binance screen**, then **Pick**. Exelix lists the text it can see on the Binance screen, and you click the matching entry.
4. Teach at least these: **Market**, **Amount box**, **Buy/Long**, **Sell/Short**, **Positions tab**, **Market close button**. Teach **Confirm**, **Leverage**, **100%** and **Close confirm** too if your Binance shows those pop-ups.
5. Optional: teach the two corners of the big price number. Exelix then reads the price off the screen and compares it with the API price.
6. Use **Test** to check a button. Testing Buy, Sell, Confirm or Close taps it for real.

The default steps for opening a long are: set leverage (if taught) → Market → type the amount → Buy/Long → Confirm (if taught). You can edit the steps under "Tap/click steps (advanced)".

---

## 5. Things to know
- **Chart, order book and trades come from Binance's official data streams, not from reading the screen.** They are the same data the Binance chart is drawn from, so they are exact and arrive in real time. Screen reading is used to find and press buttons and to cross-check the price.
- On Windows, Exelix clicks on your **main monitor**. The Binance window must stay on that screen and not be minimized. Exelix brings it to the front before each click sequence. Don't move the mouse while it is clicking.
- On Android, keep the Exelix notification running. If Binance updates its app layout, teach the changed buttons again.
- **Screen mode can't see Binance's own position numbers.** It keeps its own record of the trades it placed and estimates PnL from the live price. API mode shows Binance's real positions, PnL and liquidation price.
- If Binance's API isn't available in your country, only screen mode and paper mode will work.
- The 77% rule and the backtests describe the past. They don't promise future results. Keep your loss limits sensible.

---

## 6. Files
- `shared/www/`: the app itself (the same code on Windows and Android). `core/` holds the trading engine, the Binance client, rules, backtests, the calculator and the knowledge notes.
- `windows/`: the Windows app (Electron). `npm install` then `npm start` runs it from source; `npm run package` rebuilds the Windows build.
- `android/`: the Android Studio project (WebView, accessibility service for reading and tapping, and a keep-alive service).
- `tests/`: `node run.mjs` runs the engine tests.
