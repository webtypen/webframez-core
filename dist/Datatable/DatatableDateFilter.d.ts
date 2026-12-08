type DateFilterMatch = string | {
    $gte: string;
    $lte: string;
} | {
    $gte: Date;
    $lt: Date;
};
/** null leaves legacy operators to Datatable; undefined denotes an invalid date input. */
export declare function datatableDateFilterMatch(type: string, operator: string, value: unknown, castToDate?: boolean): DateFilterMatch | null | undefined;
export {};
