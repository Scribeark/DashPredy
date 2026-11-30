import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") || "YOUR_BRIDGE_TOKEN";
  const host = req.nextUrl.origin;

  const mq5 = `//+------------------------------------------------------------------+
//|                                              DashPredyBridge.mq5 |
//|           Non-Custodial MT5 Execution & Prop-Shield EA Bridge    |
//|  Drop onto any single MT5 chart. Allow WebRequest to your host.  |
//+------------------------------------------------------------------+
#property strict
#include <Trade\\Trade.mqh>

input string InpApiBaseUrl = "${host}";
input string InpBridgeToken = "${token}";
input int    InpPollMs = 1000;
input double InpMaxSpreadPoints = 40.0;
input ulong  InpMagicNumber = 202611;

CTrade trade;

int OnInit() {
   trade.SetExpertMagicNumber(InpMagicNumber);
   EventSetMillisecondTimer(InpPollMs);
   Print("[DashPredyBridge] Connected to ", InpApiBaseUrl);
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

   string payload = StringFormat(
      "{\\"token\\":\\"%s\\",\\"symbol\\":\\"%s\\",\\"balance\\":%.2f,\\"equity\\":%.2f,\\"positions\\":%d,\\"spread\\":%.1f}",
      InpBridgeToken, _Symbol, balance, equity, posCnt, spread
   );

   char postData[];
   char result[];
   string headers = "Content-Type: application/json\\r\\nX-Bridge-Token: " + InpBridgeToken + "\\r\\n";
   string resHeaders;
   StringToCharArray(payload, postData, 0, StringLen(payload));

   int code = WebRequest("POST", InpApiBaseUrl + "/api/mt5/heartbeat", headers, 3000, postData, result, resHeaders);
   if(code == -1) {
      Print("[DashPredyBridge] Add ", InpApiBaseUrl, " to Tools -> Options -> Expert Advisors -> Allow WebRequest");
   }
}
`;

  return new NextResponse(mq5, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": 'attachment; filename="DashPredyBridge.mq5"',
    },
  });
}
