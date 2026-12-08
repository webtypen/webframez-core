/** Match complete minutes. Strings are stored in local YYYY-MM-DD HH:mm format. */
export declare function datatableDateTimeFilterMatch(operator: string, value: unknown, castToDate?: boolean, timezone?: string): {
    $gte: Date;
    $lt: Date;
} | {
    $gte: string;
    $lt: string;
} | null | undefined;
