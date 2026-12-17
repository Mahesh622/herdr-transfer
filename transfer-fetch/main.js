import { View, div } from "gpui-kit";
import { checking, openOverlay, props, closeOverlay } from "herdr";
export default class Fetch extends View {
  init(_,cx) {
    if (checking()) return;
    const path = cx.read_from_clipboard() || "";
    cx.timer.after(1,()=>{
      closeOverlay(props().overlay);
      openOverlay({mod:"transfer-download",kind:"popup",at:"top",offset:38,
        width:740,height:0.8,props:{quick:true,path}});
    });
  }
  render() { return div().child("Reading copied path…"); }
}
