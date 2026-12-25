/** An amount in whole cents of one currency. It can't be negative, broken or mixed with another currency. */
export class Money {
  private constructor(
    readonly cents: number,
    readonly currency: string,
  ) {}

  static of(cents: number, currency: string): Money {
    if (!Number.isSafeInteger(cents) || cents < 0) throw new Error(`Not an amount in cents: ${cents}`);
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`Not a currency: ${currency}`);
    return new Money(cents, currency);
  }

  isMoreThan(other: Money): boolean {
    if (other.currency !== this.currency) throw new Error(`Can't compare ${this.currency} with ${other.currency}`);
    return this.cents > other.cents;
  }

  toString(): string {
    return `${(this.cents / 100).toFixed(2)} ${this.currency}`;
  }
}
