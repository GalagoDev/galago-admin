import "server-only";
import { getOrdersSheetRows, getReturnedSheetRows } from "./google-sheets";
import { getOperationalExportWindow } from "./order-workday";
import { exportPlan } from "./order-exports";
import { assessOrderRisks } from "./order-risk";
import { orderHistoryReader } from "./order-risk-history";
import { getExpressOneReturnRiskContacts } from "./expressone-returns";
import { deliveryDirectory } from "./postal-directory";
import { dispatchPreview } from "./expressone-dispatch";

export async function prepareExpressCycle() {
  const period=getOperationalExportWindow();
  const [rows,returns,places]=await Promise.all([getOrdersSheetRows({fresh:true}),getReturnedSheetRows({fresh:true}),
    deliveryDirectory().catch(()=>[])]);
  const plan=exportPlan(rows,period);
  const orders=[...plan.cycle,...plan.carried];
  const risks=assessOrderRisks(orders,rows,returns,new Date(),getExpressOneReturnRiskContacts(),orderHistoryReader(rows),plan.carried);
  const preview=dispatchPreview(orders,places,risks);
  return {period,preview,ready:preview.filter(r=>!r.problems),rows};
}
