// B uses the existing RTR controller and the same DSP/ATF/FW owners.
import "../app/main.mjs";
for(const name of ["source","ir"]){
  document.getElementById("open-"+name).addEventListener("click",()=>document.getElementById(name+"-file").click());
}
