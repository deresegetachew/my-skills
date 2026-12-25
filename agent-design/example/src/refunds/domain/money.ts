/** The shop's currencies. All have two decimals; one that has not needs another way to write amounts. */
const CURRENCIES = ["EUR", "USD", "GBP"] as const;

/** An amount as it is stored: plain data. */
export interface MoneyData {
  readonly cents: number;
  readonly currency: string;
}

/** An amount in whole cents of one currency. It can't be negative, broken or mixed with another currency. */
export class Money implements MoneyData {
  private constructor(
    readonly cents: number,
    readonly currency: string,
  ) {}

  static of(cents: number, currency: string): Money {
    if (!Number.isSafeInteger(cents) || cents < 0) throw new Error(`Not an amount in cents: ${cents}`);
    if (!(CURRENCIES as readonly string[]).includes(currency)) throw new Error(`Not a currency of this shop: ${currency}`);
    return new Money(cents, currency);
  }

  static from({ cents, currency }: MoneyData): Money {
    return Money.of(cents, currency);
  }

  toData(): MoneyData {
    return { cents: this.cents, currency: this.currency };
  }

  isMoreThan(other: Money): boolean {
    if (other.currency !== this.currency) throw new Error(`Can't compare ${this.currency} with ${other.currency}`);
    return this.cents > other.cents;
  }

  toString(): string {
    return `${(this.cents / 100).toFixed(2)} ${this.currency}`;
  }
}
