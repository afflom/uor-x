class Account {
  constructor(public owner: string, private balance: number, readonly id: number) {}
  deposit(n: number) { this.balance += n; return this.balance; }
  getBalance() { return this.balance; }
}
function main() {
  const a = new Account("ann", 10, 7);
  a.deposit(5);
  return [a.owner, a.getBalance(), a.id, (a as any).balance, Object.keys(a)];
}
