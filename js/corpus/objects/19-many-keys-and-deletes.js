function main(){var o={},n=0;for(var i=0;i<5000;i++)o["k"+i]=i;for(var j=0;j<5000;j++)n+=o["k"+j];
delete o.k3;o.k3=1;var ks=Object.keys(o);var p={b:1,a:2,1:3,0:4};p.c=5;delete p.a;p.a=6;
var q=Object.create(null);for(var k=0;k<100;k++){q[k%7]=k;delete q[(k+3)%7]}
return [n,ks.length,ks[0],ks[4999],Object.keys(p).join(),JSON.stringify(q),Object.getOwnPropertyNames(Object.freeze({x:1,y:2})).join(),Object.isFrozen(Object.freeze({x:1}))].join("|")}
