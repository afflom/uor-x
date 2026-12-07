function main(){function t(f){try{return String(f())}catch(e){return e.name+":"+e.message}}
var a={},b=Object.create(a),c=Object.create(b);var d=c;for(var i=0;i<100;i++)d=Object.create(d);a.deep=7;
var arr=[];for(var j=0;j<30;j++)arr.push(j%3?j:[j,j+1]);
return [t(function(){Object.setPrototypeOf(a,c)}),t(function(){Object.setPrototypeOf(a,a)}),t(function(){Object.setPrototypeOf(a,1)}),t(function(){Object.setPrototypeOf(null,a)}),t(function(){return Object.setPrototypeOf(1,a)}),
t(function(){Object.setPrototypeOf(Object.preventExtensions({}),a)}),t(function(){var f=Object.freeze({});return Object.setPrototypeOf(f,Object.prototype)===f}),d.deep,"deep" in d,arr.join(" "),String(arr).length,
t(function(){return [3,2].sort(1)})].join("|")}
