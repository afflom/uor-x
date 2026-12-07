function main(){var a=[];for(var i=0;i<40;i++)a.push((i*7919)%41);var c=[1,[2,[3,[4]]],{toString:function(){return "o"}}];c.push(c);
var st=[{k:2,v:"a"},{k:1,v:"b"},{k:2,v:"c"},{k:1,v:"d"}].sort(function(x,y){return x.k-y.k}).map(function(o){return o.v}).join("");
return [a.slice().sort().join(), a.sort(function(x,y){return x-y}).join("-"), c.join(";"), String(c), st, [undefined,3,,1].sort().length, [3,undefined,1].sort().join()].join("|");}
