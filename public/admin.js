const $=s=>document.querySelector(s),money=n=>Number(n||0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+" DT";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";");
const imgs=p=>!p||!p.image?[]:p.image.startsWith("[")?JSON.parse(p.image):[p.image];
const STATUS=["pending","confirmed","processing","shipped","delivered","cancelled"];
const CATS=["electronics","fashion","home","beauty","gaming","sports"];
let orders=[],products=[],stats={},me=null,view="dashboard",ofilter="all",oq="",pq="",editId=null,busy=false;
async function api(url,opt={}){const r=await fetch(url,opt);const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||"Error");return d}
const send=(m,body)=>({method:m,headers:{"Content-Type":"application/json"},body:JSON.stringify(body||{})});
function toast(m){const t=$("#toast");t.textContent=m;t.classList.add("show");clearTimeout(window.tt);window.tt=setTimeout(()=>t.classList.remove("show"),2600)}
const wa=p=>{const d=String(p).replace(/\D/g,"");return "https://wa.me/"+(d.length===8?"216"+d:d)};
const badge=s=>`<span class="badge s-${esc(s)}">${esc(s)}</span>`;
const dt=s=>new Date(s).toLocaleString("en-GB",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"});
const pending=()=>orders.filter(o=>o.status==="pending");

async function load(){[orders,products,stats]=await Promise.all([api("/api/admin/orders"),api("/api/admin/products"),api("/api/admin/stats")])}
function nav(){const n=pending().length;$("#nav").innerHTML=[["dashboard","▦ Dashboard"],["orders","🧾 Orders",n],["products","📦 Products"],["account","⚙ Account"]].map(x=>`<button class="${view===x[0]?"on":""}" onclick="go('${x[0]}')">${x[1]}${x[2]?`<span class="n">${x[2]}</span>`:""}</button>`).join("")}
function go(v){view=v;editId=null;render()}
function render(){nav();const T={dashboard:["Dashboard","Overview of your store"],orders:["Orders","Confirm by phone, then send to DLGros"],products:["Products","Manage your catalogue"],account:["Account","Email and password"],form:[editId?"Edit product":"Add product",""]};
const k=view==="form"?"form":view;$("#title").textContent=T[k][0];$("#sub").textContent=T[k][1];$("#view").innerHTML=({dashboard:vDash,orders:vOrders,products:vProducts,account:vAccount,form:vForm})[view]();if(view==="form")bindForm();if(view==="account")bindAccount()}

function vDash(){const days=[...Array(7)].map((_,i)=>{const d=new Date();d.setDate(d.getDate()-6+i);return d});
const key=d=>d.toDateString(),cnt=days.map(d=>orders.filter(o=>o.status!=="cancelled"&&key(new Date(o.created_at))===key(d)).length),mx=Math.max(1,...cnt);
const low=products.filter(p=>p.active&&p.stock<=5).slice(0,6),pend=pending().slice(0,5);
return `<div class="cards">
<div class="card stat"><small>Revenue</small><b>${money(stats.revenue)}</b></div>
<div class="card stat"><small>Orders</small><b>${stats.orders}</b></div>
<div class="card stat ${pend.length?"alert":""}"><small>To confirm</small><b>${pending().length}</b></div>
<div class="card stat"><small>Customers</small><b>${stats.customers}</b></div>
<div class="card stat"><small>Products</small><b>${stats.products}</b></div></div>
<div class="grid2"><div class="card"><h2>Orders — last 7 days</h2><div class="chart">${days.map((d,i)=>`<div class="bar"><b>${cnt[i]}</b><i style="height:${Math.round(cnt[i]/mx*100)}%"></i><span>${d.toLocaleDateString("en-GB",{weekday:"short"})}</span></div>`).join("")}</div></div>
<div class="card"><h2>Low stock</h2>${low.length?`<table>${low.map(p=>`<tr><td>${esc(p.name)}</td><td class="low" style="text-align:right">${p.stock} left</td></tr>`).join("")}</table>`:`<div class="empty">Stock levels are fine ✓</div>`}</div></div>
<div class="card" style="margin-top:14px"><div class="row"><h2 class="sp">Orders waiting for your call</h2><button class="btn s" onclick="go('orders')">See all</button></div>${pend.length?`<div class="tw"><table><tr><th>#</th><th>Customer</th><th>Total</th><th>Created</th><th></th></tr>${pend.map(o=>`<tr><td>#${o.id}</td><td>${esc(o.customer_name)}<br><small>${esc(o.governorate||"")}</small></td><td>${money(o.total)}</td><td>${dt(o.created_at)}</td><td>${contact(o)}</td></tr>`).join("")}</table></div>`:`<div class="empty">No pending orders 🎉</div>`}</div>`}
const contact=o=>`<a class="btn s" href="tel:${esc(o.phone)}">Call</a> <a class="btn s" target="_blank" rel="noopener" href="${wa(o.phone)}">WhatsApp</a>`;

function vOrders(){const q=oq.toLowerCase(),rows=orders.filter(o=>(ofilter==="all"||o.status===ofilter)&&(!q||(o.customer_name+" "+o.phone+" #"+o.id).toLowerCase().includes(q)));
const c=s=>s==="all"?orders.length:orders.filter(o=>o.status===s).length;
return `<div class="row" style="margin-bottom:14px">${["all",...STATUS].map(s=>`<button class="chip ${ofilter===s?"on":""}" onclick="ofilter='${s}';render()">${s==="all"?"All":s[0].toUpperCase()+s.slice(1)} (${c(s)})</button>`).join("")}<span class="sp"></span><input class="search" placeholder="Search name, phone, #id" value="${esc(oq)}" oninput="oq=this.value;keepSearch('#view input.search')"></div>
<div class="card tw">${rows.length?`<table><tr><th>Order</th><th>Customer</th><th>Delivery</th><th>Items</th><th>Total</th><th>Status</th><th>DLGros</th></tr>${rows.map(o=>`<tr>
<td><b>#${o.id}</b><br><small>${dt(o.created_at)}</small></td>
<td>${esc(o.customer_name)}<br><small>${esc(o.phone)}</small><br>${contact(o)}</td>
<td>${esc(o.governorate||"")}<br><small>${esc(o.address)}</small></td>
<td>${o.items.map(i=>esc(i.name)+" ×"+i.quantity+(i.tracking?`<br><small>📦 ${esc(i.tracking)}${i.dlgros_status?" · "+esc(i.dlgros_status):""}</small>`:"")).join("<br>")}</td>
<td><b>${money(o.total)}</b>${o.delivery_fee>0?`<br><small>incl. ${money(o.delivery_fee)} delivery</small>`:""}</td>
<td>${badge(o.status)}<br><select style="margin-top:6px;width:130px" onchange="setStatus(${o.id},this.value)">${STATUS.map(s=>`<option ${s===o.status?"selected":""}>${s}</option>`).join("")}</select></td>
<td>${o.items.some(i=>i.sku&&!i.dlgros_ref)?`<button class="btn s p" onclick="sendDl(${o.id})">Send to DLGros</button>`:""}${o.items.some(i=>i.dlgros_ref)?` <button class="btn s" onclick="refreshDl(${o.id})">Refresh</button>`:""}${o.items.every(i=>!i.sku)?'<small class="mut">manual</small>':""}</td></tr>`).join("")}</table>`:`<div class="empty">No orders here yet.</div>`}</div>`}
function keepSearch(sel){const i=$(sel),p=i.selectionStart;$("#view").innerHTML=({orders:vOrders,products:vProducts})[view]();const n=$(sel);n.focus();n.setSelectionRange(p,p)}

function vProducts(){const q=pq.toLowerCase(),rows=products.filter(p=>!q||(p.name+" "+(p.dlgros_sku||"")).toLowerCase().includes(q));
return `<div class="row" style="margin-bottom:14px"><input class="search" placeholder="Search a product" value="${esc(pq)}" oninput="pq=this.value;keepSearch('#view input.search')"><span class="sp"></span><button class="btn" onclick="importDl()">Import from DLGros</button><button class="btn p" onclick="openForm()">+ Add product</button></div>
<div class="card tw">${rows.length?`<table><tr><th></th><th>Product</th><th>Category</th><th>Price</th><th>Stock</th><th>Status</th><th></th></tr>${rows.map(p=>{const m=p.cost>0?p.price-p.cost:null;return `<tr>
<td>${imgs(p)[0]?`<img class="th" referrerpolicy="no-referrer" src="${esc(imgs(p)[0])}">`:`<div class="th" style="display:grid;place-items:center">${esc(p.emoji)}</div>`}</td>
<td><b>${esc(p.name)}</b>${p.dlgros_sku?`<br><small>${esc(p.dlgros_sku)}</small>`:""}</td><td>${esc(p.category)}</td>
<td><b>${money(p.price)}</b>${m!==null?`<br><small>cost ${money(p.cost)} · <span class="${m>8?"ok":"low"}">margin ${money(m)}</span></small>`:""}</td>
<td class="${p.stock<=5?"low":""}">${p.stock}</td><td>${p.active?'<span class="badge s-delivered">Live</span>':'<span class="badge s-pending">Hidden</span>'}</td>
<td style="white-space:nowrap"><button class="btn s" onclick="openForm(${p.id})">Edit</button> <button class="btn s d" onclick="delProduct(${p.id})">Delete</button></td></tr>`}).join("")}</table>`:`<div class="empty">No products yet. Add one or import from DLGros.</div>`}</div>`}

function openForm(id){editId=id||null;view="form";render()}
function vForm(){const p=products.find(x=>x.id===editId)||{category:"electronics",stock:10},v=k=>esc(p[k]??"");
return `<form id="pf" class="card form"><label class="full">Name<input name="name" value="${v("name")}" required></label>
<label>Category<select name="category">${CATS.map(c=>`<option ${c===p.category?"selected":""}>${c}</option>`).join("")}</select></label>
<label>Stock<input name="stock" type="number" min="0" value="${v("stock")}" required></label>
<label>Price (DT)<input name="price" type="number" step="0.01" min="0" value="${v("price")}" required></label>
<label>Old price (optional)<input name="old_price" type="number" step="0.01" min="0" value="${p.old_price||""}"></label>
<label class="full">Photos (up to 4)${editId?" — leave empty to keep the current ones":""}<input id="files" type="file" accept="image/*" multiple></label>
${imgs(p).length?`<div class="full row">${imgs(p).map(x=>`<img class="th" referrerpolicy="no-referrer" src="${esc(x)}">`).join("")}</div>`:""}
<label class="full">Details<textarea name="description" rows="6">${v("description")}</textarea></label>
<div class="full row"><button class="btn p">Save product</button><button type="button" class="btn" onclick="go('products')">Cancel</button></div></form>`}
function shrink(file){return new Promise((ok,no)=>{const i=new Image();i.onload=()=>{const k=Math.min(1,800/Math.max(i.width,i.height)),c=document.createElement("canvas");c.width=i.width*k;c.height=i.height*k;const x=c.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,c.width,c.height);x.drawImage(i,0,0,c.width,c.height);URL.revokeObjectURL(i.src);ok(c.toDataURL("image/jpeg",.8))};i.onerror=()=>no(Error("Invalid image"));i.src=URL.createObjectURL(file)})}
function bindForm(){$("#pf").onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;const p=products.find(x=>x.id===editId)||{};try{const d=Object.fromEntries(new FormData(e.target)),f=[...$("#files").files].slice(0,4);d.image=f.length?JSON.stringify(await Promise.all(f.map(shrink))):p.image||"";d.emoji=p.emoji||"🛍️";d.active=true;
await api("/api/admin/products"+(editId?"/"+editId:""),send(editId?"PUT":"POST",d));toast("Product saved ✓");await load();go("products")}catch(err){toast(err.message)}busy=false}}
async function delProduct(id){if(!confirm("Delete this product?"))return;try{await api("/api/admin/products/"+id,{method:"DELETE"});toast("Deleted");await load();render()}catch(e){toast(e.message)}}
async function importDl(){if(!confirm("Import your selected DLGros products?"))return;try{const r=await api("/api/admin/dlgros/import",send("POST"));alert(r.added+" added, "+r.updated+" updated"+(r.noimage?" ("+r.noimage+" without photo on DLGros)":"")+(r.hidden?". "+r.hidden+" product(s) have no recommended price: they are hidden. Edit them, set a price and save.":""));await load();render()}catch(e){alert(e.message)}}

async function setStatus(id,status){try{await api("/api/admin/orders/"+id,send("PUT",{status}));toast("Status updated ✓");await load();render()}catch(e){toast(e.message)}}
async function sendDl(id){if(!confirm("Send only after you confirmed the order with the customer by phone. Send to DLGros now?"))return;try{const r=await api("/api/admin/orders/"+id+"/dlgros",send("POST"));alert(r.results.map(x=>x.name+": "+(x.ok?"sent, tracking "+x.tracking:"NOT sent - "+x.error)).join("\n"))}catch(e){alert(e.message)}await load();render()}
async function refreshDl(id){try{await api("/api/admin/orders/"+id+"/dlgros-status",send("POST"));toast("Updated ✓")}catch(e){toast(e.message)}await load();render()}

function vAccount(){return `<form id="af" class="card form"><label class="full">Email<input name="email" type="email" value="${esc(me.email)}" required></label><label class="full">Current password<input name="current" type="password" required></label>
<label>New password (empty = keep)<input name="password" type="password" minlength="8"></label><label>Repeat new password<input name="again" type="password"></label><div class="full"><button class="btn p">Save changes</button></div></form>`}
function bindAccount(){$("#af").onsubmit=async e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));if(d.password!==d.again)return toast("The new passwords do not match.");try{await api("/api/admin/account",send("PUT",d));me.email=d.email;toast("Saved ✓");render()}catch(err){toast(err.message)}}}

$("#logout").onclick=async()=>{await api("/api/logout",send("POST"));location.href="/"};
$("#refresh").onclick=async()=>{await load();render();toast("Refreshed")};
$("#addTop").onclick=()=>openForm();
(async()=>{try{const s=await api("/api/session");if(!s.user||s.user.role!=="admin"){location.href="/";return}me=s.user;await load();render()}catch(e){document.body.innerHTML="<p style='padding:30px'>"+esc(e.message)+"</p>"}})();
