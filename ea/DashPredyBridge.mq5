//+------------------------------------------------------------------+
//|                                              DashPredyBridge.mq5 |
//|           Non-Custodial MT5 Execution & Prop-Shield EA Bridge    |
//|  Zero Windows VPS required by DashPredy — runs on user's MT5.    |
//+------------------------------------------------------------------+
#property strict
#include <Trade\Trade.mqh>

input string InpApiBaseUrl      = "https://dashpredy-app.vercel.app";
input string InpBridgeToken     = "PASTE_YOUR_DASHPREDY_BRIDGE_TOKEN";
input int    InpPollMs          = 1000;
input double InpMaxSpreadPoints = 40.0;
input ulong  InpMagicNumber     = 202611;

CTrade trade;

int OnInit() {
   trade.SetExpertMagicNumber(InpMagicNumber);
   EventSetMillisecondTimer(InpPollMs);
   Print("[DashPredyBridge] Initialized. Whitelist ", InpApiBaseUrl, " in MT5 Expert Advisors settings.");
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason) {
   EventKillTimer();
}

void OnTimer() {
   double balance = AccountInfoDouble(ACCOUNT_BALANCE);
   double equity  = AccountInfoDouble(ACCOUNT_EQUITY);
   int    posCnt  = PositionsTotal();
   double spread  = (double)SymbolInfoInteger(_Symbol, SYMBOL_SPREAD);

   if(spread > InpMaxSpreadPoints) return;

   string payload = StringFormat(
      "{\"token\":\"%s\",\"symbol\":\"%s\",\"balance\":%.2f,\"equity\":%.2f,\"positions\":%d,\"spread\":%.1f}",
      InpBridgeToken, _Symbol, balance, equity, posCnt, spread
   );

   char postData[];
   char result[];
   string headers = "Content-Type: application/json\r\nX-Bridge-Token: " + InpBridgeToken + "\r\n";
   string resHeaders;
   StringToCharArray(payload, postData, 0, StringLen(payload));

   int code = WebRequest("POST", InpApiBaseUrl + "/api/mt5/heartbeat", headers, 3000, postData, result, resHeaders);
   if(code == -1) {
      Print("[DashPredyBridge] WebRequest blocked — add URL to Tools -> Options -> Expert Advisors.");
   }
}
